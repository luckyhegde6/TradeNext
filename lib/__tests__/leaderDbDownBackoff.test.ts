/* @jest-environment node */

/**
 * Regression: when the DB is unavailable, `watchLeaderRole` standby re-probes
 * back off with increasing delays (capped at LEADER_DB_DOWN_MAX_MS) instead of
 * hammering the saturated connection pool. Fail-closed is unchanged: a DB-down
 * instance is never promoted to leader. Backoff resets when a real claim
 * succeeds or a healthy foreign leader appears.
 */

jest.mock("@/lib/prisma", () => {
  const first = jest.fn();
  const create = jest.fn();
  const updateAndCount = jest.fn();
  const deleteAndCount = jest.fn();
  const where = jest.fn();
  where.mockReturnValue({ where, updateAndCount, deleteAndCount });
  const WorkerStatus = { first, create, where };
  const db8 = { orm: { public: { WorkerStatus } } };
  return { __esModule: true, default: db8, db8 };
});

jest.mock("@/lib/db-utils", () => ({
  isDbUnavailableError: jest.fn(() => false),
}));

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  watchLeaderRole,
  getLeaderWatchStatuses,
  LEADER_SELF,
  LEADER_CLAIM_SLOW_MS,
  LEADER_DB_DOWN_MAX_MS,
} from "@/lib/services/leader";

const { isDbUnavailableError } = require("@/lib/db-utils") as { isDbUnavailableError: jest.Mock };

const prisma = require("@/lib/prisma").db8.orm.public.WorkerStatus as {
  first: jest.Mock;
  create: jest.Mock;
  where: jest.Mock;
};
const mockFindUnique = prisma.first;
const mockUpdateMany = (prisma.where() as unknown as { updateAndCount: jest.Mock }).updateAndCount;
const mockCreate = prisma.create;

const ourRow = { workerId: "leader-worker", workerName: LEADER_SELF, lastHeartbeat: new Date() };

function freshForeignRow() {
  return { workerId: "leader-other", workerName: "other-host-1", lastHeartbeat: new Date() };
}

describe("watchLeaderRole — DB-down re-probe backoff", () => {
  let scheduled: Array<{ fn: () => void; ms: number }>;
  let setTimeoutSpy: jest.SpiedFunction<typeof setTimeout>;

  beforeEach(() => {
    scheduled = [];
    setTimeoutSpy = jest.spyOn(global, "setTimeout").mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      scheduled.push({ fn, ms: ms ?? 0 });
      return { unref() {} } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);

    mockFindUnique.mockReset();
    mockUpdateMany.mockReset();
    mockCreate.mockReset();
    isDbUnavailableError.mockReturnValue(true); // DB down by default in this suite
    mockFindUnique.mockRejectedValue(new Error("Connection terminated due to connection timeout"));
    mockUpdateMany.mockRejectedValue(new Error("Connection terminated due to connection timeout"));

    const registry = getLeaderWatchStatuses();
    for (const key of Object.keys(registry)) delete registry[key];
  });

  afterEach(() => {
    setTimeoutSpy.mockRestore();
  });

  async function flush(): Promise<void> {
    await new Promise((r) => setImmediate(r));
  }

  it("schedules increasing backoff capped at LEADER_DB_DOWN_MAX_MS; never promotes while DB down", async () => {
    const onAcquired = jest.fn();
    const stop = watchLeaderRole("worker", { onAcquired }, { failOpen: false });

    const kickoff = scheduled.shift();
    expect(kickoff?.ms).toBe(0);
    kickoff!.fn();
    await flush();

    let next = scheduled.shift();
    expect(next?.ms).toBe(LEADER_CLAIM_SLOW_MS * 1);
    next!.fn();
    await flush();
    next = scheduled.shift();
    expect(next?.ms).toBe(LEADER_CLAIM_SLOW_MS * 2);
    next!.fn();
    await flush();
    next = scheduled.shift();
    expect(next?.ms).toBe(LEADER_CLAIM_SLOW_MS * 3);
    next!.fn();
    await flush();
    next = scheduled.shift();
    expect(next?.ms).toBe(LEADER_DB_DOWN_MAX_MS); // cap
    next!.fn();
    await flush();
    next = scheduled.shift();
    expect(next?.ms).toBe(LEADER_DB_DOWN_MAX_MS); // still capped

    expect(onAcquired).not.toHaveBeenCalled();
    expect(getLeaderWatchStatuses().worker.phase).toBe("standby");
    stop();
  });

  it("resets backoff when a healthy foreign leader appears", async () => {
    const stop = watchLeaderRole("worker", {}, { failOpen: false });

    const k0 = scheduled.shift();
    k0!.fn();
    await flush();
    const n1 = scheduled.shift();
    expect(n1?.ms).toBe(LEADER_CLAIM_SLOW_MS * 1);
    n1!.fn();
    await flush();
    const n2 = scheduled.shift();
    expect(n2?.ms).toBe(LEADER_CLAIM_SLOW_MS * 2); // backoff increased

    // DB readable; a healthy foreign leader holds a fresh lock.
    isDbUnavailableError.mockReturnValue(false);
    mockFindUnique.mockReset();
    mockFindUnique.mockResolvedValue(freshForeignRow());

    n2!.fn(); // run the already-scheduled probe
    await flush();
    const after = scheduled.shift();
    expect(after?.ms).toBe(LEADER_CLAIM_SLOW_MS); // reset to slow
    stop();
  });

  it("resets backoff when a claim succeeds", async () => {
    const onAcquired = jest.fn();
    const stop = watchLeaderRole("worker", { onAcquired }, { failOpen: false });

    const k0 = scheduled.shift();
    k0!.fn();
    await flush();
    const n1 = scheduled.shift();
    expect(n1?.ms).toBe(LEADER_CLAIM_SLOW_MS * 1);

    // DB recovered; claim succeeds on the next probe (n1 still in hand).
    isDbUnavailableError.mockReturnValue(false);
    mockFindUnique.mockReset();
    mockFindUnique.mockResolvedValueOnce(null);
    mockFindUnique.mockResolvedValueOnce(ourRow);
    mockUpdateMany.mockReset();
    mockUpdateMany.mockResolvedValue(1);

    n1!.fn();
    await flush();
    expect(onAcquired).toHaveBeenCalledTimes(1);
    expect(getLeaderWatchStatuses().worker.phase).toBe("leader");
    stop();
  });
});
