/**
 * Deploy-prep step bounding (executeDeployPrep).
 *
 * Each awaited step (flushWriteBehind / ensureSqliteBackup / syncFromPrisma)
 * must be timeout-bounded and name the step in the error, and every step timer
 * must be cleared in `finally` so Jest never hangs on a pending timer.
 */

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock };
});

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {}, db8: {} }));

jest.mock("@/lib/index-service", () => ({
  getIndexStocks: jest.fn(),
  syncStocksToDatabase: jest.fn(),
}));

jest.mock("@/lib/services/worker/task-orchestrator", () => ({
  logTaskEvent: jest.fn(async () => {}),
}));

jest.mock("@/lib/services/recommendationCronService", () => ({
  recordCronRun: jest.fn(),
  SYSTEM_JOB_NAME_BY_TASK_TYPE: {},
}));

jest.mock("@/lib/services/corpActionPurpose", () => ({
  parseActionPurpose: jest.fn(),
}));

jest.mock("@/lib/db-utils", () => ({
  isPlanLimitBreakerOpen: jest.fn(() => false),
}));

jest.mock("@/lib/sqlite", () => ({
  flushWriteBehind: jest.fn(),
  ensureSqliteBackup: jest.fn(),
}));

import { executeDeployPrep } from "@/lib/services/worker/worker-service";
import { flushWriteBehind, ensureSqliteBackup } from "@/lib/sqlite";

const flushMock = flushWriteBehind as jest.Mock;
const backupMock = ensureSqliteBackup as jest.Mock;

afterEach(() => {
  jest.useRealTimers();
});

describe("executeDeployPrep step timeouts", () => {
  test("names the hung step and rejects after its timeout", async () => {
    jest.useFakeTimers();
    flushMock.mockReturnValue(new Promise(() => {})); // never settles

    const promise = executeDeployPrep("task-timeout");
    const assertion = expect(promise).rejects.toThrow(
      "deploy prep: flushWriteBehind timed out after 2 min",
    );
    await jest.advanceTimersByTimeAsync(2 * 60_000);
    await assertion;

    expect(backupMock).not.toHaveBeenCalled();
  });

  test("clears every step timer after a successful run", async () => {
    const sqlite = {
      syncFromPrisma: jest.fn(async () => ({ totalRows: 3 })),
      persistOpsCounter: jest.fn(),
      persistDbErrorCounts: jest.fn(),
      getHealthStatus: jest.fn(() => ({ sqlite: { tables: 2 } })),
    };
    flushMock.mockResolvedValue({ flushed: { api: 2 }, retained: 1, pending: 0 });
    backupMock.mockResolvedValue(sqlite);

    jest.useFakeTimers();
    const promise = executeDeployPrep("task-ok");
    await jest.advanceTimersByTimeAsync(0);
    const result = await promise;

    expect(result).toEqual(
      expect.objectContaining({ rowsFlushed: 2, flushed: { api: 2 }, retained: 1, pending: 0 }),
    );
    expect(sqlite.syncFromPrisma).toHaveBeenCalledWith({ force: true, reason: "admin" });
    expect(jest.getTimerCount()).toBe(0);
  });
});
