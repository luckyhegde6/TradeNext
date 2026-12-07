/* @jest-environment node */

/**
 * Route-level regression for the request-body single-read bug in
 * POST /api/admin/db-health (v3.32.1 post-merge fix).
 *
 * Root cause: the handler reads `await req.json()` at the top to extract
 * `action`, then `restore` (:272) and `set_time_correction` (:434) re-read the
 * body. A Web `Request` body stream is single-use (`bodyUsed`), so the second
 * `json()` throws and the catch returns 400 — every Save Correction from the
 * UI failed with "Invalid payload" since v3.32.0 shipped (and restore failed
 * with "Invalid restore payload" since v3.21.2). Only `probe_time` worked
 * because it never re-reads.
 *
 * These tests build a real `Request` (enforcing bodyUsed semantics) and assert
 * the handler returns 200 and calls the expected services — pre-fix they all
 * 400'd on the double read. The pure timeCorrection functions are covered by
 * `lib/__tests__/timeCorrection.test.ts`; here only the route plumbing is
 * exercised (deps mocked). The GET describe additionally pins the v3.33.0
 * leader-watchdog response block (`leader` / `leaderWatch` / `leaderTuning` /
 * `liveness`) with zero-Prisma mocks.
 */

import { GET, POST } from "@/app/api/admin/db-health/route";
import { auth } from "@/lib/auth";
import { createAuditLog } from "@/lib/audit";
import {
  saveCorrection,
  clearCorrection,
  computeCorrectionOffsetMinutes,
  parseIstDateTimeLocal,
  getTimeDiagnostics,
} from "@/lib/services/timeCorrection";
import { restoreSqliteBackup, flushWriteBehind } from "@/lib/sqlite";
import {
  foldOpsCounterIntoMonthly,
  getOpsMonthlyState,
  resetOpsMonthlyForTests,
} from "@/lib/services/opsMonthly";
import { getDegradedState } from "@/lib/services/degradedMode";
import { getDegradedQueueStatus } from "@/lib/services/worker/degradedQueue";
import { getDegradedLeaderStatus } from "@/lib/services/degradedLeader";
import { spawnRegularTask } from "@/lib/services/worker/task-orchestrator";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })),
  },
}));
jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  dbOpsCounter: { reads: 0, writes: 0 },
  isDbWriteBudgetExceeded: jest.fn(() => false),
  WRITE_BUDGET_CONFIG: { writeBudget: 8000, exceeded: false },
  getDbErrorLog: jest.fn(() => []),
  getIstDayKey: jest.fn(() => "2026-09-10"),
  getDbErrorCounts: jest.fn(() => ({ _day: "2026-09-10", counts: {} })),
  default: {
    orm: {
      public: {
        WorkerTask: { create: jest.fn(), where: jest.fn() },
        TaskEvent: { create: jest.fn() },
      },
    },
  },
}));
jest.mock("@/lib/sqlite", () => ({
  ensureSqliteBackup: jest.fn(async () => null),
  getSqliteFallback: jest.fn(() => null),
  exportSqliteBackup: jest.fn(() => null),
  restoreSqliteBackup: jest.fn(async () => ({ db: 24 })),
  getWriteBehindStats: jest.fn(() => ({})),
  flushWriteBehind: jest.fn(async () => ({ flushed: {}, retained: 0, pending: 0 })),
  probePrismaNow: jest.fn(async () => ({ available: true, latencyMs: 5 })),
  probeDbTimeNow: jest.fn(async () => ({
    available: true,
    latencyMs: 5,
    dbIso: new Date().toISOString(),
  })),
  getDbLogFiles: jest.fn(() => []),
  readDbLogFile: jest.fn(() => null),
  exportDbLogsAsNdjson: jest.fn(() => null),
  pushSqliteToPrisma: jest.fn(async () => ({ pushed: false, reason: "skipped" })),
  hasSyncHistoryTable: jest.fn(() => false),
  getOutboxPending: jest.fn(() => 0),
  getSqliteDerivedCounts: jest.fn(() => ({})),
}));
jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn(async () => {}) }));
jest.mock("@/lib/services/priceCache", () => ({
  getDailyPriceCacheStatus: jest.fn(() => ({})),
  flushDailyPricesToDb: jest.fn(async () => ({ rows: 0, errors: 0 })),
}));
jest.mock("@/lib/services/leader", () => ({
  getLeaderInfo: jest.fn(() => ({})),
  getLeaderWatchStatuses: jest.fn(() => ({})),
  LEADER_SELF: "test-instance",
  LEADER_STALENESS_MS: 10 * 60_000,
  LEADER_HEARTBEAT_MS: 5 * 60_000,
  LEADER_CLAIM_FAST_MS: 60_000,
  LEADER_CLAIM_SLOW_MS: 300_000,
}));
jest.mock("@/lib/services/readTier", () => ({ getReadMetrics: jest.fn(() => ({})) }));
jest.mock("@/lib/cache", () => ({ getCacheMetrics: jest.fn(() => ({})) }));
// Track 4 (v3.58.x / spec 43 branch): `deploy_prep` runs synchronously in-request
// but still creates a worker_tasks record. Mock orchestrator unused now; mock
// breaker/db-utils as needed per test.
jest.mock("@/lib/services/worker/task-orchestrator", () => ({
  spawnRegularTask: jest.fn(async () => ({ id: "task-deploy-prep-1" })),
}));
jest.mock("@/lib/db-utils", () => ({
  isPlanLimitBreakerOpen: jest.fn(() => false),
}));
// v3.45.0 (spec 21) — the degraded block of the GET response. Mocked rather
// than real so the assertions pin the RESPONSE SHAPE (which is the page's
// contract) without coupling to mode thresholds, and so the Blobs-backed lease
// read never reaches the network from a route unit test.
jest.mock("@/lib/services/degradedMode", () => ({
  DEGRADED_MODE_SETTINGS: ["auto", "force", "off"],
  ENTER_RATIO: 0.9,
  EXIT_RATIO: 0.8,
  getDegradedState: jest.fn(() => ({
    active: false,
    mode: "auto",
    reason: "threshold",
    totalOperations: 1000,
    planLimit: 200000,
    planOperationsRemaining: 199000,
    enterAt: 180000,
    exitAt: 160000,
    breakerOpen: false,
    since: null,
  })),
}));
jest.mock("@/lib/services/worker/degradedQueue", () => ({
  DEGRADED_QUEUE_LIMITS: {
    DEDUP_WINDOW_MS: 90 * 60_000,
    DEFAULT_MAX_PER_PASS: 5,
    STALE_RUNNING_MS: 30 * 60_000,
  },
  getDegradedQueueStatus: jest.fn(() => ({
    pending: 0,
    running: 0,
    completed: 0,
    failed: 0,
    skipped: 0,
    oldestPendingAt: null,
  })),
}));
jest.mock("@/lib/services/degradedLeader", () => ({
  getDegradedLeaderStatus: jest.fn(async () => ({
    source: "unavailable",
    holder: null,
    self: "test-instance",
    leaseExpiresAt: null,
    renewals: 0,
  })),
}));
jest.mock("@/lib/services/timeCorrection", () => ({
  getTimeDiagnostics: jest.fn(() => ({ hasCorrection: false, offsetMinutes: 0 })),
  parseIstDateTimeLocal: jest.fn(() => new Date("2026-09-10T09:36:00.000Z")),
  computeCorrectionOffsetMinutes: jest.fn(() => 6),
  saveCorrection: jest.fn(),
  clearCorrection: jest.fn(),
}));

const mockAuth = auth as jest.Mock;
const mockSaveCorrection = saveCorrection as jest.Mock;
const mockClearCorrection = clearCorrection as jest.Mock;
const mockComputeOffset = computeCorrectionOffsetMinutes as jest.Mock;
const mockParseIst = parseIstDateTimeLocal as jest.Mock;
const mockGetTimeDiagnostics = getTimeDiagnostics as jest.Mock;
const mockRestoreSqliteBackup = restoreSqliteBackup as jest.Mock;
const mockCreateAuditLog = createAuditLog as jest.Mock;
const mockFlushWriteBehind = flushWriteBehind as jest.Mock;
const mockSpawnRegularTask = spawnRegularTask as jest.Mock;

function jsonPost(body: unknown): Request {
  return new Request("http://localhost/api/admin/db-health", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.mockResolvedValue({ user: { id: "1", email: "admin@tradenext6.app" } });
});

describe("POST /api/admin/db-health — request body single-read (v3.32.1 regression)", () => {
  it("set_time_correction returns 200 (NOT 400 'Invalid payload') with a valid body", async () => {
    const res = await POST(
      jsonPost({ action: "set_time_correction", istDateTime: "2026-09-10T15:06" }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.error).toBeUndefined();
    expect(json.success).toBe(true);
    expect(json.offsetMinutes).toBe(6);
  });

  it("set_time_correction persists the offset record + audits ADMIN_DB_TIME_CORRECTION_SET", async () => {
    const res = await POST(
      jsonPost({ action: "set_time_correction", istDateTime: "2026-09-10T15:06" }),
    );
    expect(res.status).toBe(200);
    expect(mockParseIst).toHaveBeenCalledWith("2026-09-10T15:06");
    expect(mockComputeOffset).toHaveBeenCalledTimes(1);
    expect(mockSaveCorrection).toHaveBeenCalledWith(
      expect.objectContaining({ offsetMinutes: 6, istInput: "2026-09-10T15:06" }),
    );
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ADMIN_DB_TIME_CORRECTION_SET" }),
    );
  });

  it("restore returns 200 (NOT 400 'Invalid restore payload') with valid base64 data", async () => {
    const base64 = Buffer.from("fake-sqlite-bytes").toString("base64");
    const res = await POST(
      jsonPost({ action: "restore", data: base64 }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.error).toBeUndefined();
    expect(json.success).toBe(true);
    expect(json.tables).toBe(24);
    expect(mockRestoreSqliteBackup).toHaveBeenCalledTimes(1);
    expect(mockRestoreSqliteBackup.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
  });

  it("still 400s cleanly (zod path) when istDateTime is missing — no behavior change", async () => {
    const res = await POST(jsonPost({ action: "set_time_correction" }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("istDateTime is required");
    expect(mockSaveCorrection).not.toHaveBeenCalled();
  });

  it("clear_time_correction returns 200 and clears the offset (no body re-read)", async () => {
    const res = await POST(jsonPost({ action: "clear_time_correction" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.cleared).toBe(true);
    expect(mockClearCorrection).toHaveBeenCalledTimes(1);
    expect(mockGetTimeDiagnostics).toHaveBeenCalled();
  });
});

describe("POST /api/admin/db-health — set_ops_counter (v3.38.0)", () => {
  beforeEach(() => {
    resetOpsMonthlyForTests();
  });

  it("scope 'today' REPLACES today's ledger entry exactly + audits ADMIN_DB_SET_OPS_COUNTER", async () => {
    foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-09-10", { reads: 999, writes: 99 });

    const res = await POST(
      jsonPost({ action: "set_ops_counter", reads: 400, writes: 50, scope: "today" }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.message).toBe("Set ops counter for 2026-09-10 (today)");
    expect(json.entry).toEqual({ reads: 400, writes: 50 });
    // Authority passed to buildQueryConsumption (Spec 22)
    expect(json.queryConsumption).toBeDefined();
    expect(json.queryConsumption.today).toEqual(expect.objectContaining({ reads: 400, writes: 50 }));

    // Ledger entry was REPLACED, not Math.max-merged (authority-fix semantics).
    expect(getOpsMonthlyState().days["2026-09-10"]).toEqual({ reads: 400, writes: 50 });
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ADMIN_DB_SET_OPS_COUNTER",
        resource: "ops_monthly",
        metadata: { scope: "today", dayKey: "2026-09-10", reads: 400, writes: 50 },
      }),
    );
  });

  it("scope 'month' backfills today so the month total matches the entered figure", async () => {
    foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-09-09", { reads: 100, writes: 20 });

    const res = await POST(
      jsonPost({ action: "set_ops_counter", reads: 300, writes: 60, scope: "month" }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.entry).toEqual({ reads: 200, writes: 40 }); // 300-100 / 60-20

    const state = getOpsMonthlyState();
    expect(state.days["2026-09-10"]).toEqual({ reads: 200, writes: 40 });
    expect(state.days["2026-09-09"]).toEqual({ reads: 100, writes: 20 }); // untouched
  });

  it("scope defaults to 'today' when omitted", async () => {
    const res = await POST(jsonPost({ action: "set_ops_counter", reads: 5, writes: 1 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.message).toBe("Set ops counter for 2026-09-10 (today)");
    expect(json.entry).toEqual({ reads: 5, writes: 1 });
  });

  it("400s with a clean error when reads/writes are missing or invalid", async () => {
    const res = await POST(jsonPost({ action: "set_ops_counter" }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("Invalid payload");
    expect(json.message).toBe("Invalid set_ops_counter payload");
    expect(mockCreateAuditLog).not.toHaveBeenCalled();
  });

  it("401s when unauthenticated (no ledger mutation)", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await POST(jsonPost({ action: "set_ops_counter", reads: 10, writes: 1 }));
    expect(res.status).toBe(401);
    expect(getOpsMonthlyState().days).toEqual({});
  });

  it("success response includes queryConsumption (regression: page Sync reads it)", async () => {
    // Pre-seed a prior day so the merge math is visible.
    foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-09-09", { reads: 100, writes: 20 });

    const res = await POST(
      jsonPost({ action: "set_ops_counter", reads: 400, writes: 50, scope: "today" }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    // Ledger today's entry replaced EXACTLY (v3.38.0 authority-fix semantics).
    expect(json.entry).toEqual({ reads: 400, writes: 50 });

    // Regression: page.tsx reads body.queryConsumption.totalOperations for the
    // Sync confirmation — the field was MISSING from this response (TypeError).
    // Assert the full post-set figure (persisted ledger merged over the live
    // counter, which set_ops_counter never zeroes).
    expect(json.queryConsumption).toEqual({
      monthKey: "2026-09",
      reads: 500,
      writes: 70,
      totalOperations: 570,
      planLimit: 200000,
      planOperationsRemaining: 199430,
      today: { dayKey: "2026-09-10", reads: 400, writes: 50 },
      perDay: [
        { day: "2026-09-10", reads: 400, writes: 50 },
        { day: "2026-09-09", reads: 100, writes: 20 },
      ],
    });

    // The response must match the dashboard GET after the set — the Sync
    // message and the refreshed dashboard always agree.
    const getRes = await GET(new Request("http://localhost/api/admin/db-health"));
    expect((await getRes.json()).queryConsumption).toEqual(json.queryConsumption);
  });
});

describe("GET /api/admin/db-health — leader watchdog block (v3.33.0)", () => {
  it("returns 200 with self, empty watchdog registry, tuning constants and liveness", async () => {
    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.leader).toEqual({
      self: "test-instance",
      worker: {},
      cronDaemon: {},
      sqliteSync: {},
    });
    // Zero-Prisma watchdog registry (mocked empty here; real empty before any
    // watchLeaderRole registers) + the cadence constants those loops run on.
    expect(json.leaderWatch).toEqual({});
    expect(json.leaderTuning).toEqual({
      stalenessMs: 10 * 60_000,
      heartbeatMs: 5 * 60_000,
      claimFastMs: 60_000,
      claimSlowMs: 300_000,
    });
    expect(json.liveness).toEqual([]);
  });
});

describe("GET /api/admin/db-health — queryConsumption monthly ledger (v3.34.0)", () => {
  beforeEach(() => {
    resetOpsMonthlyForTests();
  });

  it("returns the v3.34.0 monthly query-consumption block (seeded ledger + merged today)", async () => {
    foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-09-09", { reads: 100, writes: 20 });

    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.queryConsumption).toEqual({
      monthKey: "2026-09",
      reads: 100,
      writes: 20,
      totalOperations: 120,
      planLimit: 200000,
      planOperationsRemaining: 199880,
      today: { dayKey: "2026-09-10", reads: 0, writes: 0 },
      perDay: [
        { day: "2026-09-10", reads: 0, writes: 0 },
        { day: "2026-09-09", reads: 100, writes: 20 },
      ],
    });
  });

  it("always includes today's 0/0 row on an empty ledger", async () => {
    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.queryConsumption.monthKey).toBe("2026-09");
    expect(body.queryConsumption.reads).toBe(0);
    expect(body.queryConsumption.writes).toBe(0);
    expect(body.queryConsumption.totalOperations).toBe(0);
    expect(body.queryConsumption.planLimit).toBe(200000);
    expect(body.queryConsumption.planOperationsRemaining).toBe(200000);
    expect(body.queryConsumption.perDay).toEqual([{ day: "2026-09-10", reads: 0, writes: 0 }]);
  });

  it("rejects unauthenticated requests with 401", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Unauthorized");
  });
});

describe("POST /api/admin/db-health — deploy_prep synchronous in-request with task record (Track 4)", () => {
  const { isPlanLimitBreakerOpen } = jest.requireMock("@/lib/db-utils") as { isPlanLimitBreakerOpen: jest.Mock };
  const prismaMock = jest.requireMock("@/lib/prisma") as any;

  beforeEach(() => {
    isPlanLimitBreakerOpen.mockReturnValue(false);
    prismaMock.prisma = prismaMock.prisma || {};
  });

  it("returns 200 `synchronous` and records/completes a worker task (flush+mirror in-request)", async () => {
    const sqlite = require("@/lib/sqlite") as any;
    const prisma = require("@/lib/prisma").default as any;
    const taskUpdate = jest.fn(async () => ({}));
    prisma.orm.public.WorkerTask.create.mockResolvedValue({
      id: "task-deploy-prep-1",
      name: "Deploy prep (synchronous in-request)",
      taskType: "deploy_prep",
      priority: 10,
      status: "running",
      createdAt: new Date(),
      payload: {},
      assignedTo: null,
      cronJobId: null,
    });
    prisma.orm.public.WorkerTask.where.mockReturnValue({ update: taskUpdate });
    prisma.orm.public.TaskEvent.create.mockResolvedValue({});

    sqlite.flushWriteBehind.mockResolvedValueOnce({ flushed: { audit_log: 1 }, retained: {}, pending: {} });
    const sqliteApi = {
      upsertWorkerTask: jest.fn(),
      syncFromPrisma: jest.fn(async () => {}),
      persistOpsCounter: jest.fn(),
      persistDbErrorCounts: jest.fn(),
      getHealthStatus: jest.fn(() => ({ sqlite: { ready: true } })),
    };
    sqlite.getSqliteFallback.mockReturnValueOnce(sqliteApi);
    sqlite.ensureSqliteBackup.mockResolvedValueOnce(sqliteApi);
    sqlite.getWriteBehindStats.mockReturnValue({});
    sqlite.getOutboxPending.mockReturnValue(0);
    sqlite.hasSyncHistoryTable.mockReturnValue(false);
    sqlite.getSqliteDerivedCounts.mockReturnValue({});

    const res = await POST(jsonPost({ action: "deploy_prep" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.synchronous).toBe(true);
    expect(body.queued).toBe(false);
    expect(body.taskId).toBe("task-deploy-prep-1");
    expect(body.rowsFlushed).toBe(1);

    expect(prisma.orm.public.WorkerTask.create).toHaveBeenCalledWith(
      expect.objectContaining({ taskType: "deploy_prep", status: "running" }),
    );
    expect(prisma.orm.public.WorkerTask.where).toHaveBeenCalledWith({ id: "task-deploy-prep-1" });
    expect(taskUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed" }),
    );
    expect(sqlite.flushWriteBehind).toHaveBeenCalled();
    expect(sqliteApi.syncFromPrisma).toHaveBeenCalledWith({ force: true, reason: "admin" });
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ADMIN_DB_DEPLOY_PREP", responseStatus: 200 }),
    );
  });

  it("returns 500 with failure detail when deploy prep cannot complete", async () => {
    const sqlite = require("@/lib/sqlite") as any;
    const prisma = require("@/lib/prisma").default as any;
    prisma.orm.public.WorkerTask.create.mockResolvedValue({
      id: "task-deploy-prep-1",
      name: "Deploy prep (synchronous in-request)",
      taskType: "deploy_prep",
      priority: 10,
      status: "running",
      createdAt: new Date(),
      payload: {},
      assignedTo: null,
      cronJobId: null,
    });
    prisma.orm.public.WorkerTask.where.mockReturnValue({ update: jest.fn(async () => ({})) });
    prisma.orm.public.TaskEvent.create.mockResolvedValue({});

    sqlite.flushWriteBehind.mockResolvedValueOnce({ flushed: {}, retained: {}, pending: {} });
    sqlite.getSqliteFallback.mockReturnValue(null);
    sqlite.ensureSqliteBackup.mockResolvedValueOnce(null);
    sqlite.getWriteBehindStats.mockReturnValue({});
    sqlite.getOutboxPending.mockReturnValue(0);
    sqlite.hasSyncHistoryTable.mockReturnValue(false);
    sqlite.getSqliteDerivedCounts.mockReturnValue({});

    const res = await POST(jsonPost({ action: "deploy_prep" }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Deploy prep failed");
    expect(body.detail).toContain("SQLite backup not initialized");
    expect(body.taskId).toBe("task-deploy-prep-1");
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ADMIN_DB_DEPLOY_PREP", responseStatus: 500 }),
    );
  });
});

describe("GET /api/admin/db-health — degraded block (v3.45.0 / spec 21)", () => {
  const INACTIVE = {
    active: false,
    mode: "auto",
    reason: "threshold",
    totalOperations: 1000,
    planLimit: 200000,
    planOperationsRemaining: 199000,
    enterAt: 180000,
    exitAt: 160000,
    breakerOpen: false,
    since: null,
  };

  beforeEach(() => {
    (getDegradedState as jest.Mock).mockReturnValue(INACTIVE);
    (getDegradedQueueStatus as jest.Mock).mockReturnValue({
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      oldestPendingAt: null,
    });
    (getDegradedLeaderStatus as jest.Mock).mockResolvedValue({
      source: "unavailable",
      holder: null,
      self: "test-instance",
      leaseExpiresAt: null,
      renewals: 0,
    });
  });

  it("returns the state, queue counts, lease + tuning constants and the mode list", async () => {
    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    expect(res.status).toBe(200);
    const { degraded } = await res.json();

    expect(degraded.state).toEqual(INACTIVE);
    expect(degraded.queue).toEqual({
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      oldestPendingAt: null,
    });
    expect(degraded.leader.source).toBe("unavailable");
    // Both ratios must travel with the payload: the UI draws the enter/exit
    // markers from them instead of hardcoding 90/80 and drifting from the
    // service when the plan limit changes.
    expect(degraded.tuning.enterRatio).toBe(0.9);
    expect(degraded.tuning.exitRatio).toBe(0.8);
    expect(degraded.tuning.queue.DEFAULT_MAX_PER_PASS).toBe(5);
    expect(degraded.modes).toEqual(["auto", "force", "off"]);
  });

  it("hoists `active` from the SAME state object (hysteresis is not recomputed client-side)", async () => {
    // Inside the band: 170k ops is above exitAt (160k) but below enterAt
    // (180k). Whoever owns the hysteresis owns `active` — the route must not
    // second-guess it with arithmetic, or the console would disagree with the
    // engine that is actually running.
    (getDegradedState as jest.Mock).mockReturnValue({
      ...INACTIVE,
      active: true,
      reason: "forced",
      mode: "force",
      totalOperations: 170000,
      enterAt: 180000,
      exitAt: 160000,
    });

    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    const { degraded } = await res.json();

    expect(degraded.active).toBe(true);
    expect(degraded.state.active).toBe(true);
    expect(getDegradedState).toHaveBeenCalledTimes(1);
  });

  it("surfaces queue backlog + lease holder while engaged", async () => {
    (getDegradedState as jest.Mock).mockReturnValue({
      ...INACTIVE,
      active: true,
      reason: "breaker",
      breakerOpen: true,
      since: 1_757_000_000_000,
    });
    (getDegradedQueueStatus as jest.Mock).mockReturnValue({
      pending: 4,
      running: 1,
      completed: 12,
      failed: 2,
      skipped: 7,
      oldestPendingAt: "2026-09-10T09:00:00.000Z",
    });
    (getDegradedLeaderStatus as jest.Mock).mockResolvedValue({
      source: "blobs",
      holder: "worker-a#1234",
      self: "worker-a#1234",
      leaseExpiresAt: 1_757_000_600_000,
      renewals: 3,
    });

    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    const { degraded } = await res.json();

    expect(degraded.queue.pending).toBe(4);
    expect(degraded.queue.skipped).toBe(7);
    expect(degraded.leader).toEqual({
      source: "blobs",
      holder: "worker-a#1234",
      self: "worker-a#1234",
      leaseExpiresAt: 1_757_000_600_000,
      renewals: 3,
    });
  });

  it("401s before touching any degraded service when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/admin/db-health"));
    expect(res.status).toBe(401);
    expect(getDegradedState).not.toHaveBeenCalled();
    expect(getDegradedQueueStatus).not.toHaveBeenCalled();
    expect(getDegradedLeaderStatus).not.toHaveBeenCalled();
  });
});