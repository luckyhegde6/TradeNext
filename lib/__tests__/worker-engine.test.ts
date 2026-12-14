/**
 * Tests for worker-engine (lib/services/worker/worker-engine.ts) — v3.8.0:
 *   - reapStaleWorkerTasks: reaps WorkerTasks + DailyRecommendationRuns stuck
 *     in "running" past the 30-min staleness threshold; graceful on errors.
 *   - catchUpMissedCronJobs (spec 25): spawns ANY overdue job (no lateness
 *     cutoff — dedup governs re-fire) and hands off to the durable SQLite
 *     queue via runDegradedPathIfActive("cron") during an engaged hold.
 *   - v3.37.0 (issue #119): TASK_TIMEOUT_MS 240 min + TASK_HEARTBEAT_MS busy
 *     heartbeat; reaper + pollAndExecute catch both record the cron-ledger
 *     OUTCOME (failed) via recordSystemRunOutcome BEFORE the failed-status
 *     write; pollAndExecute lifecycle (claim, busy→idle heartbeats, timeout,
 *     breaker gating) covered with fake timers.
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"`.
 * SWC (used by next/jest) requires `jest` to be the global variable
 * for `jest.mock()` hoisting to work correctly.
 */

// ─── Mocks (MUST be before any imports — SWC hoists jest.mock) ─────────

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

// v3.23.x: controlled mock so we can toggle the Prisma plan-limit breaker.
// Defaults to CLOSED (false) so the existing suite runs unchanged.
const mockIsPlanLimitBreakerOpen = jest.fn().mockReturnValue(false);
jest.mock("@/lib/db-utils", () => ({
  __esModule: true,
  isDbUnavailableError: jest.fn().mockReturnValue(false),
  isPlanLimitBreakerOpen: (...a: unknown[]) => mockIsPlanLimitBreakerOpen(...(a as [])) as boolean,
}));

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    workerTask: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      // v3.50.0 (Spec 30 follow-up): the day-level catch-up now counts
      // catch-up tasks already enqueued today to bound itself to one/day.
      count: jest.fn(),
    },
    dailyRecommendationRun: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    cronJob: {
      findMany: jest.fn(),
      update: jest.fn(),
    },
    workerStatus: {
      upsert: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
    },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/services/worker/worker-service", () => ({
  __esModule: true,
  executeTask: jest.fn(),
  // v3.37.0 (issue #119 Fix 4): worker-engine now imports + calls
  // recordSystemRunOutcome (cron-ledger outcome recording from the engine
  // catch + reaper). The mock MUST export it or the binding is undefined and
  // the reaper loop throws mid-reap (aborting before the updateMany).
  recordSystemRunOutcome: jest.fn(() => Promise.resolve()),
}));

jest.mock("@/lib/services/worker/worker-logger", () => ({
  __esModule: true,
  createTaskLogger: jest.fn(() => ({
    info: jest.fn(),
    error: jest.fn(),
  })),
  writeLog: jest.fn(),
  resolveLogsDir: jest.fn(() => "/tmp/logs"),
}));

// v3.49.0 (Spec 28): the reaper asks the Accelerate probe whether to skip the
// sweep. Default to "DB reachable, do not skip" so the existing reap tests run
// unchanged; the skip path gets its own dedicated tests. Mocks are defined
// INSIDE the factory (SWC hoists jest.mock above const declarations — TDZ);
// tests mutate them via jest.requireMock.
jest.mock("@/lib/services/accelerateProbe", () => ({
  __esModule: true,
  shouldSkipReap: jest.fn().mockResolvedValue(false),
  getCachedAccelerateProbe: jest.fn(() => null),
}));

jest.mock("@/lib/cron-parser", () => ({
  __esModule: true,
  calculateNextRun: jest.fn(() => new Date("2026-08-12T04:30:00.000Z")),
}));

// v3.37.0 (issue #119): pollAndExecute's discovery path tries the SQLite
// mirror FIRST (`getSqliteControl()`), falling back to Prisma when absent.
// Mock it as ABSENT (null) so the poll tests exercise the Prisma path and the
// `sql?.upsertWorkerTask?.(...)` mirror syncs are consistent no-ops.
// v3.45.0: `mockSqlite` is mutable so the degraded-branch tests can present a
// mirror holding due cron jobs.
const mockSqlite: { current: Record<string, any> | null } = { current: null };
jest.mock("@/lib/sqlite", () => ({
  __esModule: true,
  getSqliteFallback: jest.fn(() => mockSqlite.current),
}));

// ── v3.45.0 (spec 21) degraded branch ──────────────────────────────────────
// Mocked (not stubbed) so each test states the exact condition under which the
// worker may bypass the Prisma breaker. The real modules must never run here:
// the point of these tests is the GATE, not the queue's internals (which
// degradedQueue.test.ts covers on its own).
const mockIsDegradedModeActive = jest.fn().mockReturnValue(false);
jest.mock("@/lib/services/degradedMode", () => ({
  __esModule: true,
  isDegradedModeActive: (...a: unknown[]) => mockIsDegradedModeActive(...(a as [])) as boolean,
}));

const mockCanExecuteDegradedWork = jest.fn().mockResolvedValue(false);
const mockDegradedLeaseHolder = jest.fn().mockReturnValue("leader-self-abc");
jest.mock("@/lib/services/degradedLeader", () => ({
  __esModule: true,
  canExecuteDegradedWork: (...a: unknown[]) => mockCanExecuteDegradedWork(...(a as [])) as Promise<boolean>,
  degradedLeaseHolder: (...a: unknown[]) => mockDegradedLeaseHolder(...(a as [])) as string,
}));

const mockEnqueueDegradedTask = jest.fn().mockReturnValue("deg-1");
const mockRunDegradedQueueOnce = jest.fn().mockResolvedValue({
  claimed: 1,
  completed: 1,
  failed: 0,
  skipped: 0,
  requeuedStale: 0,
});
jest.mock("@/lib/services/worker/degradedQueue", () => ({
  __esModule: true,
  enqueueDegradedTask: (...a: unknown[]) => mockEnqueueDegradedTask(...(a as [])) as string | null,
  runDegradedQueueOnce: (...a: unknown[]) => mockRunDegradedQueueOnce(...(a as [])) as Promise<unknown>,
}));

// Deferred-imported inside runDegradedPathIfActive.
jest.mock("@/lib/services/worker/degradedExecutor", () => ({
  __esModule: true,
  executeDegradedTask: jest.fn(),
}));

// Dynamically imported inside spawnDueCronJob / pollAndExecute / ensureDailyRecommendationRan
jest.mock("@/lib/services/worker/task-orchestrator", () => ({
  __esModule: true,
  spawnCronTask: jest.fn(),
  // v3.49.0 (Spec 30): the day-level catch-up enqueues a REGULAR task.
  spawnRegularTask: jest.fn(),
}));

// ── v3.49.0 (Spec 30) day-level recommendations catch-up ───────────────────
// ensureDailyRecommendationRan is leader-only and consults the daily-run
// success state via a dynamic import. Both are mocked so the engine test states
// the gate condition explicitly and never drags in the orchestrator/AI graph.
const mockIsLeader = jest.fn().mockResolvedValue(true);
const mockAcquireLeaderLock = jest.fn().mockResolvedValue(false);
jest.mock("@/lib/services/leader", () => ({
  __esModule: true,
  isLeader: (...a: unknown[]) => mockIsLeader(...(a as [])) as Promise<boolean>,
  // ensureWorkerEngine dynamically imports this to wake the engine after an enqueue.
  acquireLeaderLock: (...a: unknown[]) => mockAcquireLeaderLock(...(a as [])) as Promise<boolean>,
}));

const mockHasSuccessfulRunToday = jest.fn().mockResolvedValue(false);
jest.mock("@/lib/services/dailyRecommendationService", () => ({
  __esModule: true,
  hasSuccessfulRunToday: (...a: unknown[]) =>
    mockHasSuccessfulRunToday(...(a as [])) as Promise<boolean>,
}));

// Dynamically imported only on an ACTUAL enqueue (audit is never written on a skip).
jest.mock("@/lib/audit", () => ({
  __esModule: true,
  createAuditLog: jest.fn(async () => ({ id: 1 })),
}));

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  reapStaleWorkerTasks,
  pollAndExecute,
  spawnDueCronJob,
  catchUpMissedCronJobs,
  ensureDailyRecommendationRan,
  ensureWorkerEngine,
  startWorker,
  isWorkerRunning,
  stopWorkerEngine,
  STALE_MS,
  TASK_TIMEOUT_MS,
  TASK_HEARTBEAT_MS,
} from "@/lib/services/worker/worker-engine";


const prisma = require("@/lib/prisma").default as Record<string, any>;
const { spawnCronTask: mockSpawnCronTask, spawnRegularTask: mockSpawnRegularTask } =
  jest.requireMock<{ spawnCronTask: jest.Mock; spawnRegularTask: jest.Mock }>(
    "@/lib/services/worker/task-orchestrator",
  );
const { createAuditLog: mockCreateAuditLog } = jest.requireMock<{ createAuditLog: jest.Mock }>(
  "@/lib/audit",
);

const { executeTask: mockExecuteTask, recordSystemRunOutcome: mockRecordSystemRunOutcome } = require(
  "@/lib/services/worker/worker-service",
) as { executeTask: jest.Mock; recordSystemRunOutcome: jest.Mock };

describe("reapStaleWorkerTasks", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // No live workers by default — everything is reapable unless a test
    // marks a worker alive via workerStatus.findMany.
    prisma.workerStatus.findMany.mockResolvedValue([]);
    prisma.workerTask.findMany.mockResolvedValue([]);
    prisma.dailyRecommendationRun.findMany.mockResolvedValue([]);
  });

  it("reaps WorkerTasks stuck in running past the threshold", async () => {
    prisma.workerTask.findMany.mockResolvedValue([
      { id: "t1", taskType: "recommendations" },
      { id: "t2", taskType: "market_data" },
    ]);

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 2, reapedRuns: 0 });
    // v3.37.0 (issue #119): each reaped task records a cron-ledger FAILED
    // outcome FIRST (recordSystemRunOutcome's guard requires status
    // "running"), then the status write flips it to failed.
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledTimes(2);
    expect(mockRecordSystemRunOutcome).toHaveBeenNthCalledWith(1, "t1", "recommendations", false);
    expect(mockRecordSystemRunOutcome).toHaveBeenNthCalledWith(2, "t2", "market_data", false);
    const outcomeOrder = mockRecordSystemRunOutcome.mock.invocationCallOrder;
    expect(Math.max(...outcomeOrder)).toBeLessThan(
      (prisma.workerTask.updateMany as jest.Mock).mock.invocationCallOrder[0],
    );
    expect(prisma.workerTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["t1", "t2"] } },
      data: expect.objectContaining({
        status: "failed",
        completedAt: expect.any(Date),
        error: expect.stringContaining("45 min"),
      }),
    });
  });

  it("reaps DailyRecommendationRuns stuck in running (keyed on createdAt)", async () => {
    prisma.dailyRecommendationRun.findMany.mockResolvedValue([{ id: "run-1" }]);

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 1 });
    expect(prisma.dailyRecommendationRun.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["run-1"] } },
      data: expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining("45 min"),
      }),
    });
  });

  // C (durability hardening): auto-fail stale PENDING tasks.
  it("auto-fails stale pending tasks past PENDING_STALE_MS (not requeued, not counted as reaped-running, no ledger)", async () => {
    // No stale `running`, but one stale `pending`.
    (prisma.workerTask.findMany as jest.Mock).mockImplementation((args: any) =>
      args?.where?.status === "pending" ? [{ id: "p1" }] : [],
    );
    (prisma.workerTask.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 0 });
    expect(prisma.workerTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: "pending", createdAt: expect.objectContaining({ lte: expect.any(Date) }) }) }),
    );
    expect(prisma.workerTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ["p1"] }, status: "pending" }),
        data: expect.objectContaining({ status: "failed", completedAt: expect.any(Date), error: expect.stringContaining("pending") }),
      }),
    );
    expect(mockRecordSystemRunOutcome).not.toHaveBeenCalled();
  });

  // ── v3.12.0 heartbeat awareness ──────────────────────────────────────────

  it("does NOT reap tasks whose owner worker has a fresh heartbeat", async () => {
    // worker-live has a recent heartbeat; worker-gone is dead.
    prisma.workerStatus.findMany.mockResolvedValue([{ workerId: "worker-live" }]);
    prisma.workerTask.findMany
      .mockResolvedValueOnce([
        { id: "t-live", assignedTo: "worker-live", taskType: "recommendations" },
        { id: "t-dead", assignedTo: "worker-gone", taskType: "market_data" },
      ])
      .mockResolvedValueOnce([]); // no live run producers

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 1, reapedRuns: 0 });
    // ONLY the dead-owner task is reaped — the live one is left alone.
    expect(prisma.workerTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["t-dead"] } },
      data: expect.objectContaining({ status: "failed" }),
    });
    // ...and only the dead-owner task records a failed outcome.
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledTimes(1);
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledWith("t-dead", "market_data", false);
    // The liveness probe queries heartbeats within the alive window.
    expect(prisma.workerStatus.findMany).toHaveBeenCalledWith({
      where: { lastHeartbeat: { gte: expect.any(Date) } },
      select: { workerId: true },
    });
  });

  it("reaps tasks with no owner at all (legacy rows)", async () => {
    prisma.workerStatus.findMany.mockResolvedValue([{ workerId: "worker-live" }]);
    prisma.workerTask.findMany
      .mockResolvedValueOnce([{ id: "t-noowner", assignedTo: null, taskType: "recommendations" }])
      .mockResolvedValueOnce([]);

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 1, reapedRuns: 0 });
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledTimes(1);
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledWith("t-noowner", "recommendations", false);
    expect(prisma.workerTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["t-noowner"] } },
      data: expect.objectContaining({ status: "failed" }),
    });
  });

  it("does NOT reap runs while a live worker is executing a recommendations task", async () => {
    prisma.workerStatus.findMany.mockResolvedValue([{ workerId: "worker-live" }]);
    prisma.workerTask.findMany
      .mockResolvedValueOnce([]) // no stale tasks
      .mockResolvedValueOnce([{ id: "task-rec" }]); // live producer in flight
    prisma.dailyRecommendationRun.findMany.mockResolvedValue([{ id: "run-1" }]);

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 0 });
    expect(prisma.dailyRecommendationRun.updateMany).not.toHaveBeenCalled();
    // v3.37.0 (issue #119): run reaping never records a cron-ledger outcome —
    // no task was reaped, so recordSystemRunOutcome must stay untouched.
    expect(mockRecordSystemRunOutcome).not.toHaveBeenCalled();
  });

  it("reaps runs when the run-producing worker is dead", async () => {
    // No live workers at all → no live producers → stale run is reaped.
    prisma.workerStatus.findMany.mockResolvedValue([]);
    prisma.workerTask.findMany
      .mockResolvedValueOnce([
        { id: "task-rec", assignedTo: "worker-dead", taskType: "recommendations" },
      ])
      .mockResolvedValueOnce([]); // live producers = none
    prisma.dailyRecommendationRun.findMany.mockResolvedValue([{ id: "run-1" }]);

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 1, reapedRuns: 1 });
    // v3.37.0 (issue #119): the dead producer task IS reaped, so it records a
    // FAILED cron-ledger outcome first (the run reap itself never records).
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledTimes(1);
    expect(mockRecordSystemRunOutcome).toHaveBeenCalledWith("task-rec", "recommendations", false);
    expect(prisma.dailyRecommendationRun.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["run-1"] } },
      data: expect.objectContaining({ status: "failed" }),
    });
  });

  it("is a no-op when nothing is stale", async () => {
    const result = await reapStaleWorkerTasks();
    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 0 });
    expect(prisma.workerTask.updateMany).not.toHaveBeenCalled();
    expect(prisma.dailyRecommendationRun.updateMany).not.toHaveBeenCalled();
    expect(mockRecordSystemRunOutcome).not.toHaveBeenCalled();
  });

  it("never throws when the DB fails — returns zeros", async () => {
    prisma.workerStatus.findMany.mockRejectedValue(new Error("db down"));

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 0 });
    expect(prisma.workerTask.updateMany).not.toHaveBeenCalled();
    expect(prisma.dailyRecommendationRun.updateMany).not.toHaveBeenCalled();
    expect(mockRecordSystemRunOutcome).not.toHaveBeenCalled();
  });

  // ── Spec 28 (2026-10-11): Accelerate probe skip gate ──────────────────────
  it("is a no-op WITHOUT touching the DB when the Accelerate probe says skip", async () => {
    const accelerateProbeMock = jest.requireMock("@/lib/services/accelerateProbe") as {
      shouldSkipReap: jest.Mock;
    };
    accelerateProbeMock.shouldSkipReap.mockResolvedValueOnce(true);

    const result = await reapStaleWorkerTasks();

    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 0 });
    // The gate sits BEFORE the liveness read — zero Prisma reads on skip.
    expect(prisma.workerStatus.findMany).not.toHaveBeenCalled();
    expect(prisma.workerTask.findMany).not.toHaveBeenCalled();
    expect(prisma.dailyRecommendationRun.findMany).not.toHaveBeenCalled();
    expect(mockRecordSystemRunOutcome).not.toHaveBeenCalled();
  });
});

// ─── Spec 25: missed-tick catch-up (Netlify suspension recovery) ───────────
// Netlify suspends the persistent process between requests and recycles it
// roughly every 2h, so a node-cron tick landing while suspended is simply
// MISSED. catchUpMissedCronJobs is the 5-min resync piggyback: it spawns ANY
// job whose nextRun is in the past (the old ">15 min late ⇒ skip" window
// silently DROPPED once-daily jobs — spec 25) and relies on spawnDueCronJob's
// dedup as the real double-fire guard. During an engaged degraded hold
// (breaker open / force) it hands off to the durable SQLite queue instead.

describe("catchUpMissedCronJobs", () => {
  const NOW = new Date("2026-10-09T04:35:00.000Z");
  const jobFor = (id: string, nextRun: Date) => ({
    id,
    name: "Daily Recommendations (System)",
    isActive: true,
    nextRun,
    cronExpression: "30 4 * * 1-5",
    taskType: "recommendations",
    config: { systemManaged: true },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
    mockIsDegradedModeActive.mockReturnValue(false);
    mockCanExecuteDegradedWork.mockResolvedValue(false);
    mockSqlite.current = null;
    prisma.workerTask.findFirst.mockResolvedValue(null);
    prisma.cronJob.update.mockResolvedValue({});
    mockSpawnCronTask.mockResolvedValue({});
  });

  // `jest.clearAllMocks()` does NOT reset mockReturnValue/mockResolvedValue, so
  // the degraded-engaged tests below would leak `true` into later suites
  // (pollAndExecute). Restore the module defaults after each test.
  afterEach(() => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
    mockIsDegradedModeActive.mockReturnValue(false);
    mockCanExecuteDegradedWork.mockResolvedValue(false);
    mockSqlite.current = null;
  });

  it("spawns an overdue job and advances its nextRun", async () => {
    prisma.cronJob.findMany.mockResolvedValue([
      jobFor("job-1", new Date(NOW.getTime() - 5 * 60_000)),
    ]);

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 1, skipped: 0 });
    expect(mockSpawnCronTask).toHaveBeenCalledTimes(1);
    expect(mockSpawnCronTask).toHaveBeenCalledWith(
      "job-1",
      expect.objectContaining({ taskType: "recommendations" }),
    );
    // nextRun advanced so the schedule keeps ticking
    expect(prisma.cronJob.update).toHaveBeenCalledWith({
      where: { id: "job-1" },
      data: expect.objectContaining({ nextRun: expect.any(Date) }),
    });
  });

  it("recovers a LONG-overdue job instead of skipping it (no lateness cutoff — spec 25)", async () => {
    // Up to ~2h of suspension can elapse before the resync tick; a once-daily
    // job missed by far more than the old 15-min window must still run.
    prisma.cronJob.findMany.mockResolvedValue([
      jobFor("job-stale", new Date(NOW.getTime() - 90 * 60_000)),
    ]);

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 1, skipped: 0 });
    expect(mockSpawnCronTask).toHaveBeenCalledTimes(1);
  });

  it("recovers every overdue job in the list", async () => {
    prisma.cronJob.findMany.mockResolvedValue([
      jobFor("job-1", new Date(NOW.getTime() - 3 * 60_000)),
      jobFor("job-2", new Date(NOW.getTime() - 60 * 60_000)),
    ]);

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 2, skipped: 0 });
    expect(mockSpawnCronTask).toHaveBeenCalledTimes(2);
  });

  it("counts a deduped job as recovered (an in-flight task covers it)", async () => {
    prisma.cronJob.findMany.mockResolvedValue([
      jobFor("job-1", new Date(NOW.getTime() - 5 * 60_000)),
    ]);
    prisma.workerTask.findFirst.mockResolvedValue({ id: "task-1", name: "Scheduled: Daily Recommendations (System)" });

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 1, skipped: 0 });
    expect(mockSpawnCronTask).not.toHaveBeenCalled();
    // dedup branch still re-arms nextRun
    expect(prisma.cronJob.update).toHaveBeenCalled();
  });

  it("keeps going when one spawn fails (does not abort the catch-up)", async () => {
    prisma.cronJob.findMany.mockResolvedValue([
      jobFor("job-1", new Date(NOW.getTime() - 3 * 60_000)),
      jobFor("job-2", new Date(NOW.getTime() - 5 * 60_000)),
    ]);
    mockSpawnCronTask.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({});

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 1, skipped: 0 });
    expect(mockSpawnCronTask).toHaveBeenCalledTimes(2);
  });

  it("is a no-op when no cron jobs are due", async () => {
    prisma.cronJob.findMany.mockResolvedValue([]);

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 0, skipped: 0 });
    expect(mockSpawnCronTask).not.toHaveBeenCalled();
  });

  it("hands off to the durable queue (no Prisma due-read) when the breaker is OPEN", async () => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(true);
    mockIsDegradedModeActive.mockReturnValue(true); // prod: breaker open ⇒ mode active
    mockCanExecuteDegradedWork.mockResolvedValue(true);
    prisma.cronJob.findMany.mockResolvedValue([
      jobFor("job-1", new Date(NOW.getTime() - 5 * 60_000)),
    ]);

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 0, skipped: 0 });
    expect(prisma.cronJob.findMany).not.toHaveBeenCalled();
    expect(mockSpawnCronTask).not.toHaveBeenCalled();
    expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
  });

  it("hands off when degraded mode is engaged even if the breaker is CLOSED", async () => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
    mockIsDegradedModeActive.mockReturnValue(true); // operator force / threshold
    mockCanExecuteDegradedWork.mockResolvedValue(true);

    const result = await catchUpMissedCronJobs({ now: NOW });

    expect(result).toEqual({ recovered: 0, skipped: 0 });
    expect(prisma.cronJob.findMany).not.toHaveBeenCalled();
    expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
  });
});

// ─── v3.16.0 timeout constants ────────────────────────────────────────────

describe("timeout constants", () => {
  it("STALE_MS is 45 minutes", () => {
    expect(STALE_MS).toBe(45 * 60_000);
  });

  // v3.37.0 (issue #119): TASK_TIMEOUT_MS raised 40 → 240 min as a pure
  // last-resort safety net. The old "TASK_TIMEOUT_MS must be less than
  // STALE_MS" rule is GONE — a legitimately slow task is kept alive for the
  // cross-instance reaper by the per-task BUSY heartbeat, not by racing the
  // timeout.
  it("TASK_TIMEOUT_MS is 240 minutes", () => {
    expect(TASK_TIMEOUT_MS).toBe(240 * 60_000);
  });

  it("TASK_HEARTBEAT_MS is 4 minutes (busy heartbeat outruns STALE_MS)", () => {
    expect(TASK_HEARTBEAT_MS).toBe(240_000);
    expect(TASK_HEARTBEAT_MS).toBeLessThan(STALE_MS);
  });
});

// ─── v3.23.x: plan-limit breaker gating (user directive) ──────────────────
// When the Prisma plan-limit breaker is OPEN (account on hold / DB down), the
// worker poll, the stale-task reaper and the cron scheduler all SKIP their
// Prisma reads entirely — they no-op and re-check once the breaker closes.
// This eliminates the prod "Worker DB unavailable — backing off poll" and
// "Stale worker-task reap failed" spam every 30s × instances during a hold.

describe("plan-limit breaker gating", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
  });

  it("reapStaleWorkerTasks is a no-op (0/0) when the breaker is OPEN", async () => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(true);
    const result = await reapStaleWorkerTasks();
    expect(result).toEqual({ reapedTasks: 0, reapedRuns: 0 });
    // No Prisma reads/writes were attempted while the breaker is open.
    expect(prisma.workerStatus.findMany).not.toHaveBeenCalled();
    expect(prisma.workerTask.findMany).not.toHaveBeenCalled();
    expect(prisma.dailyRecommendationRun.findMany).not.toHaveBeenCalled();
    expect(prisma.workerTask.updateMany).not.toHaveBeenCalled();
    expect(mockRecordSystemRunOutcome).not.toHaveBeenCalled();
  });

  it("catchUpMissedCronJobs performs no Prisma cron read when the breaker is OPEN", async () => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(true);
    mockIsDegradedModeActive.mockReturnValue(true);
    mockCanExecuteDegradedWork.mockResolvedValue(true);
    prisma.cronJob.findMany.mockResolvedValue([]);
    await catchUpMissedCronJobs();
    expect(prisma.cronJob.findMany).not.toHaveBeenCalled();
    expect(mockSpawnCronTask).not.toHaveBeenCalled();
  });
});

// ─── v3.37.0 (issue #119): pollAndExecute lifecycle ───────────────────────
// Covers: the atomic claim (updateMany pending → running), the immediate
// busy heartbeat, the 4-min busy-heartbeat interval while a long task runs,
// the 240-min last-resort timeout, the engine-catch cron-ledger OUTCOME
// recorded BEFORE the failed-status write, and plan-limit breaker gating.

async function flushMicrotasks(count = 40) {
  for (let i = 0; i < count; i++) {
    await Promise.resolve();
  }
}

describe("pollAndExecute", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
    // Defensive: `clearAllMocks` keeps implementations, so a preceding suite
    // that mocked the degraded gate active must not leak into these normal-path
    // polls (the degraded branch returns before any Prisma work).
    mockIsDegradedModeActive.mockReturnValue(false);
    mockCanExecuteDegradedWork.mockResolvedValue(false);
    // maybeReap runs on the FIRST poll of the suite (lastReapAt starts at 0
    // and the faked Date.now is far newer) — empty reaper reads keep it a
    // no-op. Later polls are throttled by REAP_INTERVAL_MS so they skip it.
    prisma.workerStatus.findMany.mockResolvedValue([]);
    prisma.workerTask.findMany.mockResolvedValue([]);
    prisma.dailyRecommendationRun.findMany.mockResolvedValue([]);
    prisma.workerTask.findFirst.mockResolvedValue({
      id: "task-1",
      name: "Test Task",
      taskType: "recommendations",
      payload: { x: 1 },
      status: "pending",
      cronJobId: "job-1",
    });
    prisma.workerTask.updateMany.mockResolvedValue({ count: 1 });
    prisma.workerTask.update.mockResolvedValue({});
    prisma.workerStatus.upsert.mockResolvedValue({});
    mockExecuteTask.mockResolvedValue({ success: true, result: { x: 1 } });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("claims a pending task, runs it, writes completed + idle heartbeat", async () => {
    await pollAndExecute();

    // Atomic claim: pending → running assigned to this worker.
    expect(prisma.workerTask.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.workerTask.updateMany).toHaveBeenCalledWith({
      where: { id: "task-1", status: "pending" },
      data: expect.objectContaining({
        status: "running",
        assignedTo: expect.stringContaining("worker-"),
        startedAt: expect.any(Date),
      }),
    });

    expect(mockExecuteTask).toHaveBeenCalledWith("task-1", "recommendations", { x: 1 });

    expect(prisma.workerTask.update).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: expect.objectContaining({
        status: "completed",
        completedAt: expect.any(Date),
        result: { x: 1 },
        error: null,
      }),
    });

    // Immediate busy heartbeat at claim + idle heartbeat in finally = 2 writes.
    expect(prisma.workerStatus.create).toHaveBeenCalledTimes(2);
    const firstHeartbeat = (prisma.workerStatus.create as jest.Mock).mock.calls[0][0];
    expect(firstHeartbeat.data.currentTaskId).toBe("task-1");
    expect(firstHeartbeat.data.status).toBe("busy");
    const idleHeartbeat = (prisma.workerStatus.create as jest.Mock).mock.calls[1][0];
    expect(idleHeartbeat.data.currentTaskId).toBeNull();
    expect(idleHeartbeat.data.status).toBe("idle");
  });

  it("skips execution when another worker wins the atomic claim (count 0)", async () => {
    prisma.workerTask.updateMany.mockResolvedValue({ count: 0 });
    await pollAndExecute();
    expect(mockExecuteTask).not.toHaveBeenCalled();
    expect(prisma.workerStatus.create).not.toHaveBeenCalled();
    expect(prisma.workerTask.update).not.toHaveBeenCalled();
  });

  it("no-ops when there is no pending task", async () => {
    prisma.workerTask.findFirst.mockResolvedValue(null);
    await pollAndExecute();
    expect(prisma.workerTask.updateMany).not.toHaveBeenCalled();
    expect(mockExecuteTask).not.toHaveBeenCalled();
    expect(prisma.workerStatus.create).not.toHaveBeenCalled();
  });

  it("no-ops entirely when the plan-limit breaker is OPEN", async () => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(true);
    await pollAndExecute();
    expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
    expect(prisma.workerTask.updateMany).not.toHaveBeenCalled();
    expect(prisma.workerStatus.create).not.toHaveBeenCalled();
    expect(mockExecuteTask).not.toHaveBeenCalled();
  });

  it("records the cron-ledger FAILURE before the failed-status write on error", async () => {
    mockExecuteTask.mockRejectedValue(new Error("boom"));
    await pollAndExecute();

    expect(mockRecordSystemRunOutcome).toHaveBeenCalledWith("task-1", "recommendations", false);
    expect(prisma.workerTask.update).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: expect.objectContaining({ status: "failed", error: "boom" }),
    });
    const outcomeOrder = (mockRecordSystemRunOutcome as jest.Mock).mock.invocationCallOrder[0];
    const updateOrder = (prisma.workerTask.update as jest.Mock).mock.invocationCallOrder[0];
    expect(outcomeOrder).toBeLessThan(updateOrder);
  });

  it("emits a busy heartbeat every TASK_HEARTBEAT_MS while a long task runs", async () => {
    let resolveExecute: (v: unknown) => void = () => {};
    const gate = new Promise((res) => {
      resolveExecute = res as (v: unknown) => void;
    });
    mockExecuteTask.mockReturnValue(gate);

    const pollPromise = pollAndExecute();
    await flushMicrotasks(30);

    await jest.advanceTimersByTimeAsync(TASK_HEARTBEAT_MS);
    await flushMicrotasks(20);
    await jest.advanceTimersByTimeAsync(TASK_HEARTBEAT_MS);
    await flushMicrotasks(20);

    // Immediate busy heartbeat + 2 interval ticks (no idle yet — task running).
    expect(prisma.workerStatus.create).toHaveBeenCalledTimes(3);

    resolveExecute({ success: true, result: { x: 1 } });
    await pollPromise;

    // + idle heartbeat in finally; the interval stops after the task ends.
    expect(prisma.workerStatus.create).toHaveBeenCalledTimes(4);
    expect(prisma.workerTask.update).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: expect.objectContaining({ status: "completed" }),
    });
  });

  it("fails the task via the 240-min timeout and records the ledger outcome first", async () => {
    mockExecuteTask.mockReturnValue(new Promise<unknown>(() => {})); // never settles
    const pollPromise = pollAndExecute();
    await flushMicrotasks(30);

    await jest.advanceTimersByTimeAsync(TASK_TIMEOUT_MS + 1000);
    await pollPromise;

    expect(mockRecordSystemRunOutcome).toHaveBeenCalledWith("task-1", "recommendations", false);
    expect(prisma.workerTask.update).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: expect.objectContaining({
        status: "failed",
        error: expect.stringContaining("timed out after 240 min"),
      }),
    });
    const outcomeOrder = (mockRecordSystemRunOutcome as jest.Mock).mock.invocationCallOrder[0];
    const updateOrder = (prisma.workerTask.update as jest.Mock).mock.invocationCallOrder[0];
    expect(outcomeOrder).toBeLessThan(updateOrder);
  });
});

/**
 * v3.45.0 (spec 21) — the degraded branch that runs BEFORE every breaker return.
 *
 * Finding F2: with the breaker open these entry points hard-returned, so a
 * multi-day hold silently starved every cron. Finding F5: simply removing the
 * gate would duplicate side effects across N instances, so the drain is
 * leader-gated.
 *
 * Each test states ONE condition and asserts both the degraded action AND that
 * the Prisma path stayed untouched — an over-broad gate would pass a weaker
 * test, which is exactly the defect class this suite exists to prevent.
 */
/**
 * v3.45.0 (spec 21) - the degraded branch that runs BEFORE every breaker return.
 *
 * Finding F2: with the breaker open these entry points hard-returned, so a multi-day
 * hold silently starved every cron. Finding F5: simply removing the gate would
 * duplicate side effects across N instances, so the drain is leader-gated.
 *
 * Each test states ONE condition and asserts both the degraded action AND that the
 * Prisma path stayed untouched - an over-broad gate would pass a weaker test.
 */
describe("degraded branch (spec 21)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSqlite.current = null;
    mockIsDegradedModeActive.mockReturnValue(false);
    mockCanExecuteDegradedWork.mockResolvedValue(false);
    mockRunDegradedQueueOnce.mockResolvedValue({
      claimed: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      requeuedStale: 0,
    });
    prisma.workerTask.findFirst.mockResolvedValue(null);
    prisma.cronJob.findMany.mockResolvedValue([]);
  });

  describe("pollAndExecute", () => {
    it("drains the queue and touches no Prisma when breaker+mode+lease all hold", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(true);
      mockRunDegradedQueueOnce.mockResolvedValue({
        claimed: 2,
        completed: 2,
        failed: 0,
        skipped: 0,
        requeuedStale: 1,
      });

      await pollAndExecute();

      expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
      // The lease holder must be the claimed_by owner, or a row's recorded
      // owner would not match the lease that authorised the work.
      expect(mockRunDegradedQueueOnce).toHaveBeenCalledWith(
        expect.objectContaining({ leaderId: "leader-self-abc", execute: expect.any(Function) }),
      );
      // The whole point: zero Prisma while the breaker is open.
      expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
      expect(prisma.workerTask.updateMany).not.toHaveBeenCalled();
      // A "poll" tick must NOT enqueue cron work — that is the scheduler's job.
      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
    });

    it("does NOT drain when the mode is inactive even if the breaker is open", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(false);
      mockCanExecuteDegradedWork.mockResolvedValue(true);

      await pollAndExecute();

      expect(mockRunDegradedQueueOnce).not.toHaveBeenCalled();
      // Operator kill-switch must not be overridden by holding a valid lease.
      expect(mockCanExecuteDegradedWork).not.toHaveBeenCalled();
      // …and the unchanged breaker return immediately below the degraded
      // branch still fires: `off` restores today's behaviour exactly
      // (plan step 13 — "Breaker gates still short-circuit when off").
      expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
    });

    it("does NOT drain when the lease is not held (fail-closed, single writer)", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(false);

      await pollAndExecute();

      // Election is checked BEFORE any enqueue/drain: a follower that enqueued
      // would push work the leader runs, and a follower that drained would
      // double-execute an irreversible send.
      expect(mockRunDegradedQueueOnce).not.toHaveBeenCalled();
      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
      expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
    });

    it("runs the degraded path when the mode is engaged even if the breaker is CLOSED", async () => {
      // spec §E: the breaker must NOT gate the branch. threshold/force engage
      // preemptively on a healthy DB (plan risk table: "serves staler data …
      // user's explicit choice"); requiring a hold here would make the admin
      // panel's ACTIVE status cosmetic while every tick still ran Prisma.
      mockIsPlanLimitBreakerOpen.mockReturnValue(false);
      mockIsDegradedModeActive.mockReturnValue(true); // threshold/force, healthy DB
      mockCanExecuteDegradedWork.mockResolvedValue(true); // Prisma election says leader
      mockRunDegradedQueueOnce.mockResolvedValue({
        claimed: 1,
        completed: 1,
        failed: 0,
        skipped: 0,
        requeuedStale: 0,
      });
      prisma.workerTask.findFirst.mockResolvedValue(null);

      await pollAndExecute();

      expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
      // The degraded branch handled the tick → the Prisma discovery read below
      // it must never run.
      expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
    });

    it("never lets queue bookkeeping kill the worker loop", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(true);
      mockRunDegradedQueueOnce.mockRejectedValue(new Error("mirror exploded"));

      // The poll also runs the stale reaper, which is breaker-guarded; a
      // rejected drain must not reject pollAndExecute.
      await expect(pollAndExecute()).resolves.toBeUndefined();
    });
  });

  describe("catchUpMissedCronJobs (degraded hand-off)", () => {
    it("enqueues mirror-due jobs then drains, without the Prisma due-cron read", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(true);
      mockSqlite.current = {
        isReady: jest.fn(() => true),
        getDueCronJobsFromMirror: jest.fn(() => [
          {
            id: "cron-1",
            name: "Daily Recommendations",
            taskType: "recommendations",
            cronExpression: "0 10 * * *",
            nextRun: "2026-10-05T04:30:00.000Z",
            config: { systemManaged: true },
          },
          {
            id: "cron-2",
            name: "Corp Actions",
            taskType: "corp_actions",
            cronExpression: "0 18 * * *",
            nextRun: null,
            config: null,
          },
        ]),
      };

      await catchUpMissedCronJobs();

      // Enqueue BEFORE drain in the same tick, so newly-due work is noticed
      // now instead of waiting an extra tick.
      const enqueueOrder = mockEnqueueDegradedTask.mock.invocationCallOrder[0];
      const drainOrder = mockRunDegradedQueueOnce.mock.invocationCallOrder[0];
      expect(enqueueOrder).toBeLessThan(drainOrder);
      expect(mockEnqueueDegradedTask).toHaveBeenCalledTimes(2);
      expect(mockEnqueueDegradedTask).toHaveBeenNthCalledWith(1, {
        id: "cron-1",
        name: "Daily Recommendations",
        taskType: "recommendations",
        cronExpression: "0 10 * * *",
        config: { systemManaged: true },
      });
      // The due-cron read is Prisma, which is the whole reason for the branch.
      expect(prisma.cronJob.findMany).not.toHaveBeenCalled();
    });

    it("still drains the backlog when the mirror has nothing due", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(true);
      mockSqlite.current = {
        isReady: jest.fn(() => true),
        getDueCronJobsFromMirror: jest.fn(() => []),
      };

      await catchUpMissedCronJobs();

      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
      expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
    });

    it("skips enqueue but still drains when the mirror is not ready", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(true);
      mockSqlite.current = null;

      await catchUpMissedCronJobs();

      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
      expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
    });

    it("tolerates a pre-capability mirror without crashing the scheduler", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(true);
      // An older mirror may not expose the accessor at all.
      mockSqlite.current = { isReady: jest.fn(() => true) };

      await expect(catchUpMissedCronJobs()).resolves.toEqual({ recovered: 0, skipped: 0 });
      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
      expect(mockRunDegradedQueueOnce).toHaveBeenCalledTimes(1);
    });

    it("does NOT drain when the lease is held by another instance (fail-closed)", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);
      mockCanExecuteDegradedWork.mockResolvedValue(false);

      await catchUpMissedCronJobs();

      expect(mockRunDegradedQueueOnce).not.toHaveBeenCalled();
      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
      expect(prisma.cronJob.findMany).not.toHaveBeenCalled();
    });

    it("keeps the normal due-cron read when the breaker is closed and mode is off", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(false);
      prisma.cronJob.findMany.mockResolvedValue([]);

      await catchUpMissedCronJobs();

      expect(mockRunDegradedQueueOnce).not.toHaveBeenCalled();
      expect(prisma.cronJob.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe("spawnDueCronJob (direct callers, e.g. admin runNow)", () => {
    it("defers to the durable queue instead of throwing on the dedup read", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(true);
      mockIsDegradedModeActive.mockReturnValue(true);

      await spawnDueCronJob({
        id: "job-1",
        name: "Daily Recommendations",
        taskType: "recommendations",
        cronExpression: "0 10 * * *",
        config: { systemManaged: true },
      } as never);

      expect(mockEnqueueDegradedTask).toHaveBeenCalledWith({
        id: "job-1",
        name: "Daily Recommendations",
        taskType: "recommendations",
        cronExpression: "0 10 * * *",
        config: { systemManaged: true },
      });
      // The Prisma dedup read is skipped here on purpose; the queue's enqueue
      // is idempotent within its window, which makes a double enqueue a no-op.
      expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
      expect(mockSpawnCronTask).not.toHaveBeenCalled();
    });

    it("spawns normally when the mode is inactive (breaker state does not gate this branch)", async () => {
      mockIsPlanLimitBreakerOpen.mockReturnValue(false);
      mockIsDegradedModeActive.mockReturnValue(false);
      mockSpawnCronTask.mockResolvedValue({ id: "task-9" });

      await spawnDueCronJob({
        id: "job-1",
        name: "Daily Recommendations",
        taskType: "recommendations",
        cronExpression: "0 10 * * *",
        config: {},
      } as never);

      expect(mockEnqueueDegradedTask).not.toHaveBeenCalled();
      expect(mockSpawnCronTask).toHaveBeenCalledTimes(1);
    });

    it("defers to the durable queue when the mode is engaged even if the breaker is CLOSED", async () => {
      // spec §E — an operator `force` (or a threshold state) must engage
      // without a hold; requiring an open breaker here would make the admin
      // panel's mode buttons a lie.
      mockIsPlanLimitBreakerOpen.mockReturnValue(false);
      mockIsDegradedModeActive.mockReturnValue(true);

      await spawnDueCronJob({
        id: "job-1",
        name: "Daily Recommendations",
        taskType: "recommendations",
        cronExpression: "0 10 * * *",
        config: { systemManaged: true },
      } as never);

      expect(mockEnqueueDegradedTask).toHaveBeenCalledWith(
        expect.objectContaining({ id: "job-1", taskType: "recommendations" }),
      );
      expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
      expect(mockSpawnCronTask).not.toHaveBeenCalled();
    });
  });
});

/**
 * v3.49.0 (Spec 30) — day-level recommendations catch-up.
 *
 * `catchUpMissedCronJobs` (Spec 24/25) recovers jobs whose `nextRun` is overdue,
 * but a weekday run that FAILED silently — or an instance that was cold across
 * the whole 04:30 UTC window — leaves `nextRun` advanced, so nothing re-fires and
 * the page stays stale for days (prod 2026-10-11: a failed run from 2026-09-04).
 * `ensureDailyRecommendationRan` adds DAY-level semantics: on a weekday after the
 * fire time, with no successful run today and none in flight, enqueue exactly ONE
 * catch-up. These tests pin every guard, in order, plus the "audit only on an
 * actual enqueue" rule — a skip must be a silent no-op.
 */
describe("ensureDailyRecommendationRan (Spec 30)", () => {
  // Wednesday 05:00 UTC — after the 04:30 fire time, on a weekday.
  const WED_AFTER_WINDOW = new Date("2026-10-14T05:00:00.000Z");

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
    mockIsDegradedModeActive.mockReturnValue(false);
    mockIsLeader.mockResolvedValue(true);
    mockHasSuccessfulRunToday.mockResolvedValue(false);
    prisma.workerTask.findFirst.mockResolvedValue(null);
    // v3.50.0: default = no catch-up enqueued yet today (loop-bound guard).
    prisma.workerTask.count.mockResolvedValue(0);
    mockSpawnRegularTask.mockResolvedValue({ id: "task-catchup-1" });
  });

  it("enqueues exactly one catch-up run when every guard passes", async () => {
    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: true, reason: "missed-daily-window" });
    expect(mockSpawnRegularTask).toHaveBeenCalledTimes(1);
    expect(mockSpawnRegularTask).toHaveBeenCalledWith(
      expect.objectContaining({
        taskType: "recommendations",
        triggeredBy: "catchup",
      }),
    );
  });

  it("audits RECOMMENDATIONS_CATCHUP on an actual enqueue", async () => {
    await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "RECOMMENDATIONS_CATCHUP",
        resource: "recommendations",
        metadata: expect.objectContaining({ scope: "day", taskId: "task-catchup-1" }),
      }),
    );
  });

  it("never audits a SKIP — audit is written only on an enqueue", async () => {
    mockHasSuccessfulRunToday.mockResolvedValue(true);
    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "already-ran" });
    expect(mockCreateAuditLog).not.toHaveBeenCalled();
  });

  it("skips (degraded) and touches no Prisma when the plan-limit breaker is open", async () => {
    mockIsPlanLimitBreakerOpen.mockReturnValue(true);

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "degraded" });
    // The degraded SQLite queue is the designed recovery path — never Prisma here.
    expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
    expect(mockIsLeader).not.toHaveBeenCalled();
  });

  it("skips (degraded) when degraded mode is engaged even with the breaker closed", async () => {
    mockIsDegradedModeActive.mockReturnValue(true);

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "degraded" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("skips (not-leader) so N instances never double-fire", async () => {
    mockIsLeader.mockResolvedValue(false);

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "not-leader" });
    // Leader gate is BEFORE the day-level guard.
    expect(mockHasSuccessfulRunToday).not.toHaveBeenCalled();
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("skips (weekend) — NSE is closed, the weekday schedule is intentional", async () => {
    const saturday = new Date("2026-10-17T05:00:00.000Z");

    const result = await ensureDailyRecommendationRan(saturday);

    expect(result).toEqual({ enqueued: false, reason: "weekend" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("skips (before-window) — the cron will still fire normally today", async () => {
    const beforeFire = new Date("2026-10-14T03:00:00.000Z");

    const result = await ensureDailyRecommendationRan(beforeFire);

    expect(result).toEqual({ enqueued: false, reason: "before-window" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("skips (already-ran) when a successful run exists for today", async () => {
    mockHasSuccessfulRunToday.mockResolvedValue(true);

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "already-ran" });
    // The dedup + in-flight reads are only reached after the day-level guard.
    expect(prisma.workerTask.count).not.toHaveBeenCalled();
    expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
  });

  // v3.50.0 (Spec 30 follow-up): a failed day keeps hasSuccessfulRunToday()
  // false, so the 5-min resync re-enqueued endlessly (prod 2026-10-14/15: ~70
  // runs → ~70 duplicate Telegram notices). One catch-up per day is the bound.
  it("skips (already-enqueued-today) when a catch-up was already enqueued today", async () => {
    prisma.workerTask.count.mockResolvedValue(1);

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "already-enqueued-today" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
    // Bounded to one: the in-flight check is not even reached.
    expect(prisma.workerTask.findFirst).not.toHaveBeenCalled();
  });

  it("bounds the dedup window to today's UTC midnight + the catchup trigger", async () => {
    await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(prisma.workerTask.count).toHaveBeenCalledWith({
      where: {
        taskType: "recommendations",
        triggeredBy: "catchup",
        createdAt: { gte: new Date("2026-10-14T00:00:00.000Z") },
      },
    });
  });

  it("skips (dedup-check-failed) when the dedup count throws", async () => {
    prisma.workerTask.count.mockRejectedValue(new Error("DB down"));

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "dedup-check-failed" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("skips (in-flight) when a recommendations task is already pending/running", async () => {
    prisma.workerTask.findFirst.mockResolvedValue({ id: "inflight-1" });

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "in-flight" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("skips (in-flight-check-failed) when the in-flight read throws", async () => {
    prisma.workerTask.findFirst.mockRejectedValue(new Error("DB down"));

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "in-flight-check-failed" });
    expect(mockSpawnRegularTask).not.toHaveBeenCalled();
  });

  it("returns (enqueue-failed) when the spawn rejects — never throws", async () => {
    mockSpawnRegularTask.mockRejectedValue(new Error("spawn boom"));

    const result = await ensureDailyRecommendationRan(WED_AFTER_WINDOW);

    expect(result).toEqual({ enqueued: false, reason: "enqueue-failed" });
  });
});

/**
 * ensureWorkerEngine wakes the poll loop after an enqueue (spawnRegularTask /
 * spawnAsyncTask create a pending row but cannot start the engine themselves).
 * It must be a no-op when already running, leader-gated (fail-closed) when not,
 * and never throw. stopWorkerEngine() in afterEach resets the module state.
 */
describe("ensureWorkerEngine", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsPlanLimitBreakerOpen.mockReturnValue(false);
    mockAcquireLeaderLock.mockResolvedValue(false);
    // startWorker's background work (reaper + idle heartbeat) is fire-and-forget;
    // empty reads keep it a quiet no-op.
    prisma.workerStatus.findFirst.mockResolvedValue(null);
    prisma.workerStatus.create.mockResolvedValue({});
    prisma.workerStatus.findMany.mockResolvedValue([]);
    prisma.workerTask.findMany.mockResolvedValue([]);
    prisma.dailyRecommendationRun.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    stopWorkerEngine();
    mockAcquireLeaderLock.mockResolvedValue(false);
  });

  it("is a no-op when the worker is already running", async () => {
    startWorker();
    expect(isWorkerRunning()).toBe(true);

    const result = await ensureWorkerEngine();

    expect(result).toBe(true);
    expect(mockAcquireLeaderLock).not.toHaveBeenCalled();
  });

  it("starts the worker when it acquires the leader lock", async () => {
    mockAcquireLeaderLock.mockResolvedValue(true);
    expect(isWorkerRunning()).toBe(false);

    const result = await ensureWorkerEngine();

    expect(result).toBe(true);
    expect(mockAcquireLeaderLock).toHaveBeenCalledWith("worker", { failOpen: false });
    expect(isWorkerRunning()).toBe(true);
  });

  it("does not start the worker when another instance holds the lock", async () => {
    mockAcquireLeaderLock.mockResolvedValue(false);

    const result = await ensureWorkerEngine();

    expect(result).toBe(false);
    expect(isWorkerRunning()).toBe(false);
  });

  it("never throws when leader election fails", async () => {
    mockAcquireLeaderLock.mockRejectedValue(new Error("db down"));

    await expect(ensureWorkerEngine()).resolves.toBe(false);
    expect(isWorkerRunning()).toBe(false);
  });
});
