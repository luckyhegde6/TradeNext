/**
 * Tests for lib/services/leader.ts (v3.22.0) — distributed leader election for
 * the in-process daemon:
 *   - acquireLeaderLock: stale-claim, fresh-create ownership, unique-conflict
 *     standby, DB-unavailable degrade to local leader.
 *   - renewLeaderLock: refreshes heartbeat, stands down if the row was taken.
 *   - releaseLeaderLock: clears only our own row.
 *   - isLeader / getLeaderInfo.
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"`. SWC (used by
 * next/jest) requires `jest` to be the global variable for `jest.mock()`
 * hoisting to work correctly.
 */

// ─── Mocks (MUST be before any imports — SWC hoists jest.mock) ─────────

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

jest.mock("@/lib/db-utils", () => ({
  __esModule: true,
  ...jest.requireActual("@/lib/db-utils"),
  isDbUnavailableError: jest.fn(() => false),
}));

jest.mock("@/lib/prisma", () => {
  const create = jest.fn();
  const updateAndCount = jest.fn();
  const deleteAndCount = jest.fn();
  const first = jest.fn();
  const where: jest.Mock = jest.fn();
  const chain: Record<string, unknown> = { updateAndCount, deleteAndCount };
  where.mockReturnValue(chain);
  chain.where = where;
  return {
    __esModule: true,
    db8: {
      orm: {
        public: {
          // updateAndCount/deleteAndCount are returned by where(); mirrored here
          // so the suite can hold stable jest handles.
          WorkerStatus: { where, create, first, updateAndCount, deleteAndCount },
        },
      },
    },
  };
});

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  acquireLeaderLock,
  renewLeaderLock,
  releaseLeaderLock,
  isLeader,
  getLeaderInfo,
  leaderWorkerId,
  LEADER_SELF,
  LEADER_STALENESS_MS,
  LEADER_HEARTBEAT_MS,
} from "@/lib/services/leader";


const workerStatus = require("@/lib/prisma").db8.orm.public.WorkerStatus as {
  where: jest.Mock;
  create: jest.Mock;
  updateAndCount: jest.Mock;
  deleteAndCount: jest.Mock;
  first: jest.Mock;
};

const { isDbUnavailableError } = require("@/lib/db-utils") as { isDbUnavailableError: jest.Mock };

describe("leaderWorkerId / constants", () => {
  it("maps a role to a stable single-writer workerId", () => {
    expect(leaderWorkerId("worker")).toBe("leader-worker");
    expect(leaderWorkerId("cron-daemon")).toBe("leader-cron-daemon");
    expect(leaderWorkerId("sqlite-sync")).toBe("leader-sqlite-sync");
  });

  it("exposes host-pid self identifier and staleness window", () => {
    expect(typeof LEADER_SELF).toBe("string");
    expect(LEADER_SELF).toContain("-");
    expect(LEADER_STALENESS_MS).toBe(10 * 60_000);
    expect(LEADER_HEARTBEAT_MS).toBe(300_000);
  });
});

describe("acquireLeaderLock", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isDbUnavailableError.mockReturnValue(false);
  });

  it("acquires by claiming an existing stale (expired) lock", async () => {
    workerStatus.updateAndCount.mockResolvedValue(1);
    workerStatus.create.mockResolvedValue({ id: "x" });

    const result = await acquireLeaderLock("worker");

    expect(result).toBe(true);
    expect(workerStatus.updateAndCount).toHaveBeenCalledTimes(1);
    expect(workerStatus.where).toHaveBeenCalledWith({ workerId: "leader-worker" });
    const rangeField = { lastHeartbeat: { lt: jest.fn((v: Date) => v) } };
    workerStatus.where.mock.calls[1][0](rangeField);
    expect(rangeField.lastHeartbeat.lt).toHaveBeenCalledWith(expect.any(Date));
    // We should NOT have fallen through to create once the stale claim hit.
    expect(workerStatus.create).not.toHaveBeenCalled();
  });

  it("acquires by creating a fresh lock when no stale row exists", async () => {
    workerStatus.updateAndCount.mockResolvedValue(0);
    workerStatus.create.mockResolvedValue({ id: "new" });

    const result = await acquireLeaderLock("cron-daemon");

    expect(result).toBe(true);
    expect(workerStatus.create).toHaveBeenCalledTimes(1);
    const data = workerStatus.create.mock.calls[0][0];
    expect(data.workerId).toBe("leader-cron-daemon");
    expect(data.workerName).toBe(LEADER_SELF);
  });

  it("stands by when another instance holds a fresh lock (unique conflict P2002)", async () => {
    workerStatus.updateAndCount.mockResolvedValue(0);
    workerStatus.create.mockRejectedValue({ code: "P2002" });

    const result = await acquireLeaderLock("sqlite-sync");

    expect(result).toBe(false);
  });

  it("rethrows non-conflict create errors that are not DB-unavailable", async () => {
    workerStatus.updateAndCount.mockResolvedValue(0);
    const boom = new Error("validation failed");
    workerStatus.create.mockRejectedValue(boom);
    isDbUnavailableError.mockReturnValue(false);

    await expect(acquireLeaderLock("worker")).rejects.toThrow("validation failed");
  });

  it("degrades to local leader when the DB is unavailable (fail-open)", async () => {
    workerStatus.updateAndCount.mockRejectedValue({ code: "P6003" });
    isDbUnavailableError.mockReturnValue(true);

    const result = await acquireLeaderLock("worker");

    expect(result).toBe(true);
  });

  it("fails closed on DB unavailability when requested by a serverless runner", async () => {
    workerStatus.updateAndCount.mockRejectedValue({ code: "P6003" });
    isDbUnavailableError.mockReturnValue(true);

    const result = await acquireLeaderLock("worker", { failOpen: false });

    expect(result).toBe(false);
    expect(workerStatus.create).not.toHaveBeenCalled();
  });

  it("returns false when a non-DB generic error escapes election", async () => {
    workerStatus.updateAndCount.mockRejectedValue(new Error("boom"));
    isDbUnavailableError.mockReturnValue(false);

    const result = await acquireLeaderLock("worker");

    expect(result).toBe(false);
  });
});

describe("renewLeaderLock", () => {

  it("fails closed on DB outage when renewing a serverless lease", async () => {
    workerStatus.updateAndCount.mockRejectedValue({ code: "P6003" });
    isDbUnavailableError.mockReturnValue(true);

    const result = await renewLeaderLock("worker", { failOpen: false });

    expect(result).toBe(false);
  });
  beforeEach(() => jest.clearAllMocks());

  it("returns true when it refreshed its own heartbeat", async () => {
    workerStatus.updateAndCount.mockResolvedValue(1);

    const result = await renewLeaderLock("worker");

    expect(result).toBe(true);
    const where = workerStatus.where.mock.calls[0][0];
    expect(where.workerId).toBe("leader-worker");
    expect(where.workerName).toBe(LEADER_SELF);
  });

  it("stands down when the row was taken by someone else (0 matches)", async () => {
    workerStatus.updateAndCount.mockResolvedValue(0);

    const result = await renewLeaderLock("worker");

    expect(result).toBe(false);
  });

  it("keeps local leadership when the DB is down (fail-open)", async () => {
    workerStatus.updateAndCount.mockRejectedValue({ code: "P6003" });
    isDbUnavailableError.mockReturnValue(true);

    const result = await renewLeaderLock("worker");

    expect(result).toBe(true);
  });
});

describe("releaseLeaderLock", () => {
  beforeEach(() => jest.clearAllMocks());

  it("clears only the row that belongs to us", async () => {
    workerStatus.deleteAndCount.mockResolvedValue(1);

    await releaseLeaderLock("worker");

    const where = workerStatus.where.mock.calls[0][0];
    expect(where.workerId).toBe("leader-worker");
    expect(where.workerName).toBe(LEADER_SELF);
  });

  it("does not throw when the DB is unavailable", async () => {
    workerStatus.deleteAndCount.mockRejectedValue({ code: "P6003" });
    isDbUnavailableError.mockReturnValue(true);

    await expect(releaseLeaderLock("worker")).resolves.toBeUndefined();
  });
});

describe("isLeader", () => {
  beforeEach(() => jest.clearAllMocks());

  it("is true when the row belongs to us", async () => {
    workerStatus.first.mockResolvedValue({ workerId: "leader-worker", workerName: LEADER_SELF });

    const result = await isLeader("worker");

    expect(result).toBe(true);
  });

  it("is false when another instance leads", async () => {
    workerStatus.first.mockResolvedValue({ workerId: "leader-worker", workerName: "some-other-host-999" });

    const result = await isLeader("worker");

    expect(result).toBe(false);
  });

  it("is true on DB-unavailable (degraded local leadership)", async () => {
    workerStatus.first.mockRejectedValue({ code: "P6003" });
    isDbUnavailableError.mockReturnValue(true);

    const result = await isLeader("worker");

    expect(result).toBe(true);
  });

  it("C: is false on DB-unavailable when failOpen:false (fail-closed worker/cron path)", async () => {
    workerStatus.first.mockRejectedValue(new Error("Connection terminated due to connection timeout"));
    isDbUnavailableError.mockReturnValue(true);

    const result = await isLeader("worker", { failOpen: false });

    expect(result).toBe(false);
  });

  it("C: default remains fail-open for non-worker/cron callers", async () => {
    workerStatus.first.mockRejectedValue(new Error("Connection terminated due to connection timeout"));
    isDbUnavailableError.mockReturnValue(true);

    const result = await isLeader("sqlite-sync");

    expect(result).toBe(true);
  });
});

describe("getLeaderInfo", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns the leader row for diagnostics", async () => {
    const row = { workerId: "leader-cron-daemon", workerName: LEADER_SELF, lastHeartbeat: new Date() };
    workerStatus.first.mockResolvedValue(row);

    const info = await getLeaderInfo("cron-daemon");

    expect(info).toEqual(row);
    expect(workerStatus.first).toHaveBeenCalledWith({ workerId: "leader-cron-daemon" });
  });

  it("returns null when there is no leader or the read fails", async () => {
    workerStatus.first.mockResolvedValue(null);
    expect(await getLeaderInfo("sqlite-sync")).toBeNull();

    workerStatus.first.mockRejectedValue(new Error("x"));
    expect(await getLeaderInfo("sqlite-sync")).toBeNull();
  });
});