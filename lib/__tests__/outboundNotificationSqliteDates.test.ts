/* @jest-environment node */

jest.mock("sql.js", () => ({ __esModule: true, default: jest.fn() }));

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {},
  db8: {},
  dbOpsCounter: {},
  dbErrorCounts: {},
  getIstDayKey: jest.fn(),
}));

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  resolveLogsDir: jest.fn(() => "logs"),
}));

jest.mock("@/lib/db-utils", () => ({
  __esModule: true,
  isDbUnavailableError: jest.fn(() => false),
  isPlanLimitBreakerOpen: jest.fn(() => false),
}));

jest.mock("@/lib/db-raw", () => ({ __esModule: true, queryRaw: jest.fn(), rawQueryPlan: jest.fn() }));
jest.mock("@/lib/services/opsMonthly", () => ({ __esModule: true, foldOpsCounterIntoMonthly: jest.fn(), getOpsMonthlyState: jest.fn() }));
jest.mock("@/lib/services/readTier", () => ({ __esModule: true, recordRead: jest.fn() }));

describe("SQLite outbound notification date filtering", () => {
  const execCalls: Array<{ sql: string; params: unknown[] }> = [];

  beforeAll(() => {
    const db = {
      exec: jest.fn((sql: string, params: unknown[] = []) => {
        execCalls.push({ sql, params });
        return [];
      }),
      run: jest.fn(),
    };
    (globalThis as any).__sqliteBackup = {
      db,
      ready: true,
      syncing: false,
      prismaAvailable: true,
      lastSyncAt: null,
      lastProbeAt: null,
      syncHistory: [],
      probeTimer: null,
      opsPersistTimer: null,
      sqliteBytes: 0,
      wbBuffer: [],
      wbLastFlushAt: null,
      wbLastFlushCounts: {},
      wbLastPromoted: {},
      wbLastRetained: {},
      wbFlushTimer: null,
      nsePromoteTimer: null,
    };
  });

  beforeEach(() => {
    execCalls.length = 0;
  });

  it("adds created_at bounds to both read and count queries", () => {
    const { getSqliteFallback } = require("@/lib/sqlite") as {
      getSqliteFallback: () => {
        getOutboundNotifications: (o: object) => unknown[];
        countOutboundNotifications: (o: object) => number;
      } | null;
    };
    const fb = getSqliteFallback()!;
    const dates = { from: "2026-01-01", to: "2026-02-01T00:00:00.000Z" };
    fb.getOutboundNotifications(dates);
    fb.countOutboundNotifications(dates);

    expect(execCalls).toHaveLength(2);
    for (const call of execCalls) {
      expect(call.sql).toContain("created_at >= ?");
      expect(call.sql).toContain("created_at <= ?");
      expect(call.params.slice(0, 2)).toEqual(["2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"]);
    }
  });

  it("ignores invalid date strings", () => {
    const { getSqliteFallback } = require("@/lib/sqlite") as {
      getSqliteFallback: () => {
        getOutboundNotifications: (o: object) => unknown[];
      } | null;
    };
    getSqliteFallback()!.getOutboundNotifications({ from: "bad", to: "nope" });
    expect(execCalls[0].sql).not.toContain("created_at >=");
  });
});
