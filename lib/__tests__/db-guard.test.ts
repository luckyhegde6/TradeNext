// lib/__tests__/db-guard.test.ts
//
// Parity tests for the shared DB guard core (Plan 44, Phase 2): the Prisma 8
// middleware reimplementation of the Prisma 7 `$allOperations` behaviors.

import {
  createDbGuardMiddleware,
  dbErrorCounts,
  dbOpsCounter,
  getDbErrorCounts,
  getDbErrorLog,
  getIstDayKey,
  guardPool,
  guardQueryable,
  isDbWriteBudgetExceeded,
  observeDbError,
  observeDbSuccess,
  prisma8UrlRejection,
  resolveDatabaseUrl,
  resolveQueryTimeoutMs,
  shouldRejectWriteOperation,
  tallyDbOperation,
  WRITE_BUDGET,
  type DbGuardContext,
} from "@/lib/db-guard";
import {
  classifyDbError,
  isPlanLimitBreakerOpen,
  openPlanLimitBreaker,
  resetPlanLimitBreaker,
  PlanLimitOpenError,
} from "@/lib/db-utils";

interface FakeContext extends DbGuardContext {
  parent?: FakeContext;
  log: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
}

function makeContext(parent?: FakeContext): FakeContext {
  const states = new Map<string | symbol, Record<string | symbol, unknown>>();
  return {
    parent,
    log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    state(key) {
      let state = states.get(key);
      if (!state) {
        state = {};
        states.set(key, state);
      }
      return state;
    },
  };
}

const plan = (sql: string, lane = "orm-client") => ({ sql, meta: { lane } });

let savedOps: { reads: number; writes: number; _day: string };
let savedErrorCounts: { _day: string; counts: Record<string, number> };

beforeEach(() => {
  resetPlanLimitBreaker();
  savedOps = { ...dbOpsCounter };
  savedErrorCounts = { _day: dbErrorCounts._day, counts: { ...dbErrorCounts.counts } };
});

afterEach(() => {
  resetPlanLimitBreaker();
  Object.assign(dbOpsCounter, savedOps);
  dbErrorCounts._day = savedErrorCounts._day;
  dbErrorCounts.counts = savedErrorCounts.counts as typeof dbErrorCounts.counts;
  jest.useRealTimers();
});

describe("IST day key + ops counting", () => {
  it("getIstDayKey is the IST calendar day, not UTC", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-05T18:30:00Z")); // 00:00 IST on the 6th
    expect(getIstDayKey()).toBe("2026-12-06");
    jest.setSystemTime(new Date("2026-12-05T18:00:00Z")); // 23:30 IST on the 5th
    expect(getIstDayKey()).toBe("2026-12-05");
  });

  it("tallies reads and writes, and resets on IST day rollover", () => {
    dbOpsCounter.reads = 0;
    dbOpsCounter.writes = 0;
    tallyDbOperation("read");
    tallyDbOperation("write");
    tallyDbOperation("write");
    expect(dbOpsCounter.reads).toBe(1);
    expect(dbOpsCounter.writes).toBe(2);

    dbOpsCounter._day = "1999-01-01";
    tallyDbOperation("read");
    expect(dbOpsCounter._day).toBe(getIstDayKey());
    expect(dbOpsCounter.reads).toBe(1);
    expect(dbOpsCounter.writes).toBe(0);
  });
});

describe("write budget", () => {
  it("rejects only ABOVE the budget (v3.19.0 semantics) and reports >= externally", () => {
    dbOpsCounter.writes = WRITE_BUDGET;
    expect(shouldRejectWriteOperation()).toBe(false);
    expect(isDbWriteBudgetExceeded()).toBe(true);
    dbOpsCounter.writes = WRITE_BUDGET + 1;
    expect(shouldRejectWriteOperation()).toBe(true);
  });
});

describe("plan-limit breaker", () => {
  it("fast-fails while open WITHOUT counting the operation", async () => {
    const middleware = createDbGuardMiddleware();
    const readsBefore = dbOpsCounter.reads;
    openPlanLimitBreaker();
    await expect(middleware.beforeEncode!(plan("select 1"), makeContext())).rejects.toThrow(
      PlanLimitOpenError,
    );
    expect(dbOpsCounter.reads).toBe(readsBefore);
  });

  it("closes after a successful statement (hold lifted)", async () => {
    const middleware = createDbGuardMiddleware();
    openPlanLimitBreaker();
    expect(isPlanLimitBreakerOpen()).toBe(true);
    await middleware.activityEnded!(
      { kind: "statement" },
      { kind: "statement", outcome: "succeeded", latencyMs: 3 },
      makeContext(),
    );
    expect(isPlanLimitBreakerOpen()).toBe(false);
  });

  it("observeDbSuccess closes an open breaker", () => {
    openPlanLimitBreaker();
    observeDbSuccess();
    expect(isPlanLimitBreakerOpen()).toBe(false);
  });
});

describe("per-query timeout", () => {
  it("honors PRISMA_QUERY_TIMEOUT_MS and defaults to 120s", () => {
    expect(resolveQueryTimeoutMs({ PRISMA_QUERY_TIMEOUT_MS: "5000" })).toBe(5000);
    expect(resolveQueryTimeoutMs({})).toBe(120_000);
  });
});

describe("error recording / classification", () => {
  it("records a Prisma 8 runtime envelope in the typed bucket", () => {
    const before = getDbErrorCounts().counts.timeout;
    const envelope = Object.assign(new Error("query deadline exceeded"), {
      name: "RuntimeError",
      code: "BUDGET.TIME_EXCEEDED",
      category: "BUDGET",
      severity: "error",
    });
    observeDbError(envelope, "User", "findMany");
    expect(getDbErrorCounts().counts.timeout).toBe(before + 1);
    expect(getDbErrorLog().at(-1)?.message).toContain("query deadline exceeded");
  });

  it("classifies Prisma 8 codes and SQLSTATEs", () => {
    expect(
      classifyDbError(Object.assign(new Error("connect failed"), { code: "DRIVER.CONNECTION_FAILED" })),
    ).toBe("connection");
    expect(
      classifyDbError(Object.assign(new Error("canceling statement"), { sqlState: "57014" })),
    ).toBe("timeout");
    expect(
      classifyDbError(Object.assign(new Error("duplicate key"), { kind: "sql_query", sqlState: "23505" })),
    ).toBe("other");
  });

  it("trips the breaker on a plan-limit hold, not on a transient blip", () => {
    observeDbError(Object.assign(new Error("fetch failed"), { code: "UND_ERR_CONNECT_TIMEOUT" }));
    expect(isPlanLimitBreakerOpen()).toBe(false);
    observeDbError(
      Object.assign(new Error("There is a hold on your account. Reason: planLimitReached."), {
        code: "P6003",
      }),
    );
    expect(isPlanLimitBreakerOpen()).toBe(true);
  });
});

describe("benign unique conflicts", () => {
  it("does not record P2002 or SQLSTATE 23505", () => {
    const logLength = getDbErrorLog().length;
    observeDbError(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    observeDbError(Object.assign(new Error("duplicate key value"), { kind: "sql_query", sqlState: "23505" }));
    expect(getDbErrorLog().length).toBe(logLength);
  });
});

describe("Prisma 8 middleware counting", () => {
  it("counts one operation per orm-call, not per statement", async () => {
    const middleware = createDbGuardMiddleware();
    const ormCall = makeContext();
    await middleware.activityStarted!({ kind: "orm-call" }, ormCall);
    const readsBefore = dbOpsCounter.reads;
    await middleware.beforeEncode!(plan("select 1"), makeContext(ormCall));
    await middleware.beforeEncode!(plan("select 2"), makeContext(ormCall));
    expect(dbOpsCounter.reads).toBe(readsBefore + 1);
  });

  it("counts standalone statements individually", async () => {
    const middleware = createDbGuardMiddleware();
    const writesBefore = dbOpsCounter.writes;
    await middleware.beforeEncode!(plan("insert into t values (1)"), makeContext());
    await middleware.beforeEncode!(plan("insert into t values (2)"), makeContext());
    expect(dbOpsCounter.writes).toBe(writesBefore + 2);
  });

  it("rejects ORM writes over budget but exempts the raw lane", async () => {
    const middleware = createDbGuardMiddleware();
    dbOpsCounter.writes = WRITE_BUDGET;

    await expect(
      middleware.beforeEncode!(plan("insert into t values (1)", "orm-client"), makeContext()),
    ).rejects.toThrow(/write budget exceeded/);

    dbOpsCounter.writes = WRITE_BUDGET;
    await expect(
      middleware.beforeEncode!(plan("insert into t values (2)", "dsl"), makeContext()),
    ).resolves.toBeUndefined();
  });

  it("classifies SELECT as read and INSERT/UPDATE/DELETE as write", async () => {
    const middleware = createDbGuardMiddleware();
    const readsBefore = dbOpsCounter.reads;
    const writesBefore = dbOpsCounter.writes;
    await middleware.beforeEncode!(plan("  -- comment\n select 1"), makeContext());
    await middleware.beforeEncode!(plan("update t set a = 1"), makeContext());
    await middleware.beforeEncode!(plan("delete from t"), makeContext());
    expect(dbOpsCounter.reads).toBe(readsBefore + 1);
    expect(dbOpsCounter.writes).toBe(writesBefore + 2);
  });

  it("logs query timing only when queryLog is enabled", async () => {
    const withLog = createDbGuardMiddleware({ queryLog: true });
    const ctx = makeContext();
    await withLog.beforeEncode!(plan("select 1"), ctx);
    await withLog.activityEnded!(
      { kind: "statement" },
      { kind: "statement", outcome: "succeeded", latencyMs: 7 },
      ctx,
    );
    expect(ctx.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ msg: "prisma8:query", latencyMs: 7 }),
    );

    const withoutLog = createDbGuardMiddleware();
    const quietCtx = makeContext();
    await withoutLog.activityEnded!(
      { kind: "statement" },
      { kind: "statement", outcome: "succeeded", latencyMs: 7 },
      quietCtx,
    );
    expect(quietCtx.log.info).not.toHaveBeenCalled();
  });
});

describe("pg driver observation", () => {
  it("records a failed query and rethrows the original error", async () => {
    const error = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    const client = { query: jest.fn().mockRejectedValue(error) };
    guardQueryable(client);
    const logLength = getDbErrorLog().length;
    await expect(client.query("select 1")).rejects.toBe(error);
    expect(getDbErrorLog().length).toBe(logLength + 1);
  });

  it("is idempotent and wraps pooled clients once", async () => {
    const pooledClient = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const pool = { connect: jest.fn().mockResolvedValue(pooledClient) };
    const guardedPool = guardPool(pool);
    const first = await guardedPool.connect();
    const wrappedQuery = first.query;
    guardPool(guardedPool);
    const second = await guardedPool.connect();
    expect(second.query).toBe(wrappedQuery);
    await expect(second.query("select 1")).resolves.toEqual({ rows: [] });
  });
});

describe("environment URL selection", () => {
  const local = "postgresql://local";
  const remote = "postgresql://remote";

  it("local + USE_REMOTE_DB=true prefers DATABASE_REMOTE", () => {
    expect(
      resolveDatabaseUrl({ ENVIRONMENT: "local", USE_REMOTE_DB: "true", DATABASE_URL: local, DATABASE_REMOTE: remote }),
    ).toBe(remote);
  });

  it("local without the flag uses DATABASE_URL", () => {
    expect(resolveDatabaseUrl({ ENVIRONMENT: "local", DATABASE_URL: local, DATABASE_REMOTE: remote })).toBe(local);
  });

  it("production treats DATABASE_URL as authoritative, with DATABASE_REMOTE only as fallback", () => {
    expect(resolveDatabaseUrl({ ENVIRONMENT: "production", DATABASE_URL: local, DATABASE_REMOTE: remote })).toBe(local);
    expect(resolveDatabaseUrl({ ENVIRONMENT: "production", DATABASE_REMOTE: remote })).toBe(remote);
  });

  it("rejects Accelerate URLs for the Prisma 8 runtime", () => {
    expect(prisma8UrlRejection("prisma+postgres://accelerate.prisma-data.net/?api_key=x")).toMatch(
      /does not support Accelerate/,
    );
    expect(prisma8UrlRejection("prisma://accelerate.prisma-data.net/?api_key=x")).toMatch(
      /does not support Accelerate/,
    );
    expect(prisma8UrlRejection("postgresql://db")).toBeNull();
    expect(prisma8UrlRejection("")).toBeNull();
  });
});
