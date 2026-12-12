/* @jest-environment node */

/**
 * Spec 51 Q5 (baseline) mirror trust policy for admin control-plane GETs.
 *
 * On a Prisma/DB-unavailable error the route may serve the SQLite control
 * mirror, but only while isControlMirrorFresh(table, CONTROL_TTL_MS) is true.
 * Fresh mirror -> mirror rows + X-Data-Source: mirror / X-Data-Age-Ms: 0
 * (daemon object route: optional source/ageMs fields). Stale/empty -> the
 * existing 500. Success paths keep their exact JSON shape + X-Data-Source: prisma.
 */

jest.mock("@/lib/auth", () => ({ __esModule: true, auth: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("@/lib/prisma", () => {
  const cronJob = { where: jest.fn(), orderBy: jest.fn() };
  cronJob.where.mockReturnValue(cronJob);
  const workerStatus = { first: jest.fn(), orderBy: jest.fn() };
  const workerTask = {
    where: jest.fn(), orderBy: jest.fn(), limit: jest.fn(),
    all: jest.fn(), groupBy: jest.fn(), aggregate: jest.fn(),
  };
  workerTask.where.mockReturnValue(workerTask);
  workerTask.orderBy.mockReturnValue(workerTask);
  workerTask.limit.mockReturnValue(workerTask);
  workerTask.groupBy.mockReturnValue(workerTask);
  return { __esModule: true, default: { orm: { public: { CronJob: cronJob, WorkerStatus: workerStatus, WorkerTask: workerTask } } } };
});
jest.mock("@/lib/sqlite", () => ({ __esModule: true, getSqliteFallback: jest.fn() }));
jest.mock("@/lib/services/worker/cron-daemon", () => ({
  __esModule: true,
  getCronDaemonStatus: jest.fn(),
  isDaemonHeartbeatFresh: jest.fn(),
  DAEMON_ID: "daemon-1",
}));
jest.mock("@/lib/services/leader", () => ({
  __esModule: true,
  leaderWorkerId: jest.fn((role: string) => `leader-${role}`),
  LEADER_STALENESS_MS: 10 * 60_000,
}));
jest.mock("@/lib/services/worker/task-orchestrator", () => ({
  spawnCronTask: jest.fn(), spawnAsyncTask: jest.fn(), spawnRegularTask: jest.fn(),
  getTaskWithEvents: jest.fn(), getTaskStats: jest.fn(),
}));
jest.mock("@/lib/services/worker/worker-service", () => ({ executeTask: jest.fn() }));
jest.mock("@/lib/services/recommendationCronService", () => ({
  recordCronRun: jest.fn(),
  RECOMMENDATION_CRON_NAME: "Daily Recommendations",
  RECOMMENDATION_PERFORMANCE_CRON_NAME: "Recommendation Performance",
}));

import { GET as cronGET } from "@/app/api/admin/cron/route";
import { GET as daemonGET } from "@/app/api/admin/cron/daemon/route";
import { GET as workersGET } from "@/app/api/admin/workers/route";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { getSqliteFallback } from "@/lib/sqlite";
import { getCronDaemonStatus, isDaemonHeartbeatFresh } from "@/lib/services/worker/cron-daemon";
import { getTaskStats } from "@/lib/services/worker/task-orchestrator";

const TTL = 5 * 60_000;
const holdError = Object.assign(
  new Error("There is a hold on your account. Reason: planLimitReached."),
  { code: "P6003" },
);

const cronJob = prisma.orm.public.CronJob as unknown as { where: jest.Mock; orderBy: jest.Mock };
const workerStatus = prisma.orm.public.WorkerStatus as unknown as { first: jest.Mock; orderBy: jest.Mock };
const workerTask = prisma.orm.public.WorkerTask as unknown as {
  where: jest.Mock; orderBy: jest.Mock; limit: jest.Mock;
  all: jest.Mock; groupBy: jest.Mock; aggregate: jest.Mock;
};
const mockSqlite = getSqliteFallback as jest.Mock;

function sqliteWith(opts: {
  fresh?: boolean;
  cronJobs?: Array<Record<string, unknown>>;
  statuses?: Array<Record<string, unknown>>;
  tasks?: Array<Record<string, unknown>>;
}) {
  const mock = {
    isReady: () => true,
    isControlMirrorFresh: jest.fn(() => opts.fresh ?? true),
    getCronJobs: () => opts.cronJobs ?? [],
    getWorkerStatuses: () => opts.statuses ?? [],
    getWorkerTasks: () => opts.tasks ?? [],
  };
  mockSqlite.mockReturnValue(mock);
  return mock;
}

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue({ user: { id: "admin-1", role: "admin" } });
  cronJob.orderBy.mockReturnValue({ all: jest.fn() });
  workerStatus.orderBy.mockReturnValue({ limit: () => ({ all: jest.fn() }) });
  workerTask.where.mockReturnValue(workerTask);
  workerTask.orderBy.mockReturnValue(workerTask);
  workerTask.limit.mockReturnValue(workerTask);
  workerTask.groupBy.mockReturnValue(workerTask);
  (getCronDaemonStatus as jest.Mock).mockReturnValue({ running: false, lastHeartbeatAt: null });
  (isDaemonHeartbeatFresh as jest.Mock).mockImplementation(
    (d?: Date | null) => d != null && Date.now() - d.getTime() < 10 * 60_000,
  );
});

describe("GET /api/admin/cron (Spec 51 Q5 baseline)", () => {
  test("success keeps the array shape and sets X-Data-Source: prisma", async () => {
    const rows = [{ id: "c1", name: "daily", isActive: true }];
    cronJob.orderBy.mockReturnValue({ all: jest.fn().mockResolvedValue(rows) });

    const res = await cronGET(new Request("http://localhost/api/admin/cron"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(rows);
    expect(res.headers.get("X-Data-Source")).toBe("prisma");
  });

  test("DB unavailable + fresh mirror serves mirror rows with headers", async () => {
    cronJob.orderBy.mockReturnValue({ all: jest.fn().mockRejectedValue(holdError) });
    const sqlite = sqliteWith({
      cronJobs: [
        { id: "c1", name: "daily", is_active: true, task_type: "recommendations" },
        { id: "c2", name: "sync", is_active: false, task_type: "stock_sync" },
      ],
    });

    const res = await cronGET(new Request("http://localhost/api/admin/cron?isActive=true"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { id: "c1", name: "daily", is_active: true, task_type: "recommendations" },
    ]);
    expect(res.headers.get("X-Data-Source")).toBe("mirror");
    expect(res.headers.get("X-Data-Age-Ms")).toBe("0");
    expect(sqlite.isControlMirrorFresh).toHaveBeenCalledWith("cron_job", TTL);
  });

  test("DB unavailable + stale mirror keeps the 500", async () => {
    cronJob.orderBy.mockReturnValue({ all: jest.fn().mockRejectedValue(holdError) });
    sqliteWith({ fresh: false, cronJobs: [{ id: "c1" }] });

    const res = await cronGET(new Request("http://localhost/api/admin/cron"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to fetch cron jobs" });
  });
});

describe("GET /api/admin/workers (Spec 51 Q5 baseline)", () => {
  test("success keeps the object shape and sets X-Data-Source: prisma", async () => {
    const tasks = [{ id: "t1", createdAt: "2026-12-10T10:00:00Z" }];
    workerTask.all.mockResolvedValue(tasks);
    workerTask.aggregate.mockResolvedValue([]);
    (getTaskStats as jest.Mock).mockResolvedValue({ pending: 1 });

    const res = await workersGET(new Request("http://localhost/api/admin/workers?limit=50"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tasks, stats: [], statsByCategory: [], taskStats: { pending: 1 } });
    expect(res.headers.get("X-Data-Source")).toBe("prisma");
  });

  test("DB unavailable + fresh mirror serves mirrored tasks, recomputed stats, null taskStats", async () => {
    workerTask.all.mockRejectedValue(holdError);
    const sqlite = sqliteWith({
      tasks: [
        { id: "t1", task_type: "recommendations", task_category: "cron", status: "pending" },
        { id: "t2", task_type: "stock_sync", task_category: "cron", status: "failed" },
      ],
    });

    const res = await workersGET(new Request("http://localhost/api/admin/workers?limit=10"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tasks).toEqual([
      { id: "t1", taskType: "recommendations", taskCategory: "cron", status: "pending" },
      { id: "t2", taskType: "stock_sync", taskCategory: "cron", status: "failed" },
    ]);
    expect(body.stats).toEqual([{ status: "pending", _count: 1 }, { status: "failed", _count: 1 }]);
    expect(body.statsByCategory).toEqual([
      { taskCategory: "cron", status: "pending", _count: 1 },
      { taskCategory: "cron", status: "failed", _count: 1 },
    ]);
    expect(body.taskStats).toBeNull();
    expect(res.headers.get("X-Data-Source")).toBe("mirror");
    expect(sqlite.isControlMirrorFresh).toHaveBeenCalledWith("worker_task", TTL);
  });

  test("DB unavailable + stale mirror keeps the 500", async () => {
    workerTask.all.mockRejectedValue(holdError);
    sqliteWith({ fresh: false });

    const res = await workersGET(new Request("http://localhost/api/admin/workers"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to fetch worker tasks" });
  });
});

describe("GET /api/admin/cron/daemon (Spec 51 Q5 baseline)", () => {
  test("DB unavailable + fresh mirror keeps the object fields and adds source/ageMs", async () => {
    workerStatus.first.mockRejectedValue(holdError);
    const beat = new Date(Date.now() - 30_000);
    sqliteWith({
      statuses: [{ worker_id: "daemon-1", last_heartbeat: beat.toISOString() }],
    });

    const res = await daemonGET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ running: true, source: "mirror", ageMs: 0 });
    expect(body.lastHeartbeatAt).toEqual(beat.toISOString());
    expect(body.lastHeartbeatAgeMs).toBeGreaterThanOrEqual(0);
    expect(res.headers.get("X-Data-Source")).toBe("mirror");
  });

  test("DB unavailable + stale mirror keeps the 500", async () => {
    workerStatus.first.mockRejectedValue(holdError);
    sqliteWith({ fresh: false });

    const res = await daemonGET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to read daemon status" });
  });
});
