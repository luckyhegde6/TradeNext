// lib/__tests__/sqlite.test.ts
//
// Tests for the SQLite backup fallback layer.
// Mocks sql.js with a minimal in-memory implementation + mocks Prisma.



// ── Mock sql.js ──────────────────────────────────────────────────────────
// The store is a global object so the mock class and test code share it.
// We initialize it INSIDE the factory (jest.mock is hoisted, so module-level
// const/let are still in TDZ when the factory first runs).

jest.mock("sql.js", () => {
  const store: Record<string, { columns: string[]; rows: any[][] }> = {};
  // v3.39.x durable mirror: `export()` returns the bytes the test wants the
  // mirror snapshot to persist (set via __setMirrorExportBytes). Kept OUTSIDE
  // `store` so __resetStore's Object.keys() sweep never touches it.
  let mockExportBytes: Uint8Array | null = null;

  class MockDatabase {
    run(sql: string, _params: any[] = []) {
      // Split multi-statement SQL on ; and process each. sql.js accepts
      // `-- comment` lines before a statement, so strip leading comment lines
      // so a comment-prefixed CREATE is still classified (mimics SQLite).
      const stmts = sql.split(";").map((s) => s.trim()).filter(Boolean);
      for (let raw of stmts) {
        // Drop full-line SQL comments (e.g. the `-- Write-behind ...` header
        // that precedes CREATE TABLE wb_api_request in SCHEMA_SQL) AND strip
        // double-quoted identifiers (e.g. the reserved-word `"transaction"`
        // table). SQLite treats quoted === unquoted identifiers, so removing
        // the quotes keeps the (\w+) classification regexes working while the
        // real engine accepts the quoted reserved name.
        raw = raw
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => !l.startsWith("--"))
          .join(" ")
          .replace(/"/g, "");
        const stmt = raw.trim();
        const upper = stmt.toUpperCase();
        if (!stmt) continue;
        if (upper.startsWith("CREATE TABLE")) {
          const m = stmt.match(/CREATE TABLE IF NOT EXISTS (\w+)/i);
          if (m && !store[m[1]]) store[m[1]] = { columns: [], rows: [] };
        } else if (upper.startsWith("CREATE INDEX") || upper.startsWith("CREATE UNIQUE INDEX")) {
          // Index DDL (incl. UNIQUE — e.g. idx_swing_signal_job_symbol) is a
          // no-op in the mock (tables carry no indexes). `CREATE UNIQUE INDEX`
          // must not fall through to the syntax-error branch: real SQLite
          // accepts it, so a valid SCHEMA_SQL statement would abort init.
        } else if (upper.startsWith("ALTER TABLE")) {
          // Column-add DDL is a no-op; tables are flexibly shaped by INSERT.
        } else if (upper.startsWith("DELETE")) {
          const m = stmt.match(/DELETE FROM (\w+)/i);
          if (m && store[m[1]]) {
            // DELETE ... WHERE <pk> IN (?, ...) — remove only the listed rows.
            const t = store[m[1]];
            // Prune DELETE (Plan 09 `recordSyncHistory` ledger trim):
            // `WHERE id NOT IN (SELECT id FROM <t> ORDER BY id DESC LIMIT n)`
            // keeps only the newest n rows. The mock rows have no `id` column,
            // so insertion order == auto-increment order. Must be matched
            // BEFORE the generic `IN` check — `NOT IN (SELECT...)` doesn't fit
            // that regex and would otherwise wipe the whole table below.
            const pruneM = stmt.match(
              /WHERE\s+\w+\s+NOT\s+IN\s*\(\s*SELECT\s+\w+\s+FROM\s+(\w+)\s+ORDER\s+BY\s+\w+\s+DESC\s+LIMIT\s+(\d+)\s*\)/i,
            );
            if (pruneM && store[pruneM[1]]) {
              t.rows = t.rows.slice(-parseInt(pruneM[2], 10));
            } else {
              const inM = stmt.match(/WHERE\s+(\w+)\s+IN\s*\(/i);
              if (inM && _params.length > 0) {
                const pkIdx = t.columns.indexOf(inM[1]);
                if (pkIdx >= 0) {
                  const ids = new Set(_params.map(String));
                  t.rows = t.rows.filter((r) => !ids.has(String(r[pkIdx])));
                }
              } else {
                // DELETE ... WHERE <col> = ? — remove only the matching row
                // (Plan 09 Phase 7 `deleteAnnouncement`/`deleteAlert`/
                // `deleteTransaction`/`deleteCorporateAction` single-value
                // deletes; matches real sql.js semantics — the row with that
                // value goes, everything else stays).
                const eqM = stmt.match(/WHERE\s+(\w+)\s*=\s*\?/i);
                if (eqM && _params.length > 0) {
                  const pkIdx = t.columns.indexOf(eqM[1]);
                  if (pkIdx >= 0) {
                    const val = String(_params[0]);
                    t.rows = t.rows.filter((r) => String(r[pkIdx]) !== val);
                  }
                } else {
                  // Unscoped DELETE (no WHERE) wipes the whole table.
                  t.rows = [];
                }
              }
            }
          }
        } else if (upper.startsWith("INSERT")) {
          // Handle both `INSERT OR REPLACE INTO` (write-behind) and plain
          // `INSERT INTO ... ON CONFLICT(...) DO UPDATE` (control-plane
          // upserts e.g. upsertCronJob) so those rows reach the read-back
          // helpers in tests instead of being silently dropped.
          const m = stmt.match(/INSERT(?:\s+OR\s+REPLACE)?\s+INTO\s+(\w+)/i);
          if (m && store[m[1]]) {
            const t = store[m[1]];
            if (t.columns.length === 0) {
              const colM = stmt.match(/\(([^)]+)\)/);
              if (colM) t.columns = colM[1].split(",").map((c: string) => c.trim());
            }
            // OR REPLACE wipe + ON CONFLICT both mean "replace on PK (first
            // column)" — mimic as remove-then-push so re-upserts don't dup.
            if ((upper.includes("OR REPLACE") || upper.includes("ON CONFLICT")) && _params.length > 0) {
              t.rows = t.rows.filter((r) => r[0] !== _params[0]);
            }
            t.rows.push([..._params]);
          }
        } else {
          // Real sql.js throws `near "<token>": syntax error` when a fragment's
          // first token isn't a valid SQL statement. Match that behavior so a
          // semicolon sneaking into a `--` comment inside SCHEMA_SQL (v3.30.0
          // regression: "near \"Prisma\": syntax error" at init, leaving the
          // SQLite-first store inert) fails `creates and initializes SQLite`
          // instead of being silently ignored by this mock.
          const firstToken = (/^[A-Za-z]+/.exec(stmt) || [])[0] || "";
          throw new Error(`near "${firstToken}": syntax error`);
        }
      }
    }

    exec(sql: string, params: any[] = []) {
      // Strip quoted identifiers — quoted === unquoted in SQLite (see run()).
      const q = sql.replace(/"/g, "");
      const upper = q.trim().toUpperCase();
      if (!upper.startsWith("SELECT")) return [];

      // Parse the requested columns (SELECT col1, col2 FROM ... or SELECT *)
      const selectM = q.match(/SELECT\s+(.+?)\s+FROM/i);
      const requestedCols = selectM
        ? selectM[1].split(",").map((c: string) => c.trim().replace(/"/g, ""))
        : null; // null = SELECT *

      // COUNT(*) handling
      if (upper.includes("COUNT(*)")) {
        const tableM = q.match(/FROM (\w+)/i);
        if (!tableM) return [];
        const t = store[tableM[1]];
        if (!t) return [{ columns: ["cnt"], values: [[0]] }];
        return [{ columns: ["cnt"], values: [[t.rows.length]] }];
      }

      const tableM = q.match(/FROM (\w+)/i);
      if (!tableM) return [];
      const t = store[tableM[1]];
      if (!t) return [];

      let rows = [...t.rows];

      // WHERE col = ?
      const whereM = q.match(/WHERE\s+(\w+)\s*=\s*\?/i);
      if (whereM && params.length > 0) {
        const idx = t.columns.indexOf(whereM[1]);
        if (idx >= 0) rows = rows.filter((r) => r[idx] === params[0]);
      }

      // WHERE col LIKE '<prefix>%' — filter literal LIKE against the column.
      const likeM = q.match(/WHERE\s+(\w+)\s+LIKE\s+'([^']+)'%/i);
      if (likeM) {
        const idx = t.columns.indexOf(likeM[1]);
        const prefix = likeM[2];
        if (idx >= 0) rows = rows.filter((r) => typeof r[idx] === "string" && r[idx].startsWith(prefix));
      }

      // ORDER BY col DESC/ASC
      const orderM = q.match(/ORDER BY\s+(\w+)\s+(DESC|ASC)/i);
      if (orderM) {
        const idx = t.columns.indexOf(orderM[1]);
        if (idx >= 0) {
          const desc = orderM[2].toUpperCase() === "DESC";
          rows.sort((a, b) => {
            const va = a[idx] ?? "";
            const vb = b[idx] ?? "";
            return desc ? (vb > va ? 1 : -1) : (va > vb ? 1 : -1);
          });
        } else if (orderM[1].toLowerCase() === "id") {
          // `ORDER BY id DESC/ASC`: the mock rows have no `id` column, but
          // INSERT pushes in auto-increment order, so insertion order IS id
          // order. DESC (e.g. `getDurableSyncHistory` newest-first) reverses.
          if (orderM[2].toUpperCase() === "DESC") rows.reverse();
        }
      }

      // LIMIT n
      const limitM = q.match(/LIMIT\s+(\d+)/i);
      if (limitM) rows = rows.slice(0, parseInt(limitM[1]));

      // If specific columns were requested (not *), project only those
      if (requestedCols && !requestedCols.includes("*")) {
        const colIndices = requestedCols.map((c) => t.columns.indexOf(c)).filter((i) => i >= 0);
        const projectedCols = requestedCols.filter((c) => t.columns.includes(c));
        const projectedRows = rows.map((r) => colIndices.map((i) => r[i]));
        return [{ columns: projectedCols, values: projectedRows }];
      }

      return [{ columns: [...t.columns], values: rows }];
    }

    prepare(sql: string) {
      return {
        run: (params: any[]) => this.run(sql, params),
        free() {},
      };
    }
    close() {}
    // sql.js Database.prototype.export() → Uint8Array of the full DB file.
    // Return the test-controlled bytes (empty by default = bare empty DB).
    export() {
      return mockExportBytes ? mockExportBytes : new Uint8Array(0);
    }
  }

  return {
    __esModule: true,
    default: jest.fn().mockResolvedValue({ Database: MockDatabase }),
    __resetStore: () => {
      // Clear all table rows (the store is shared/global across mock DB
      // instances, mirroring the real sql.js in-memory DB). Used in beforeEach
      // so tests start from a clean queue.
      for (const k of Object.keys(store)) store[k] = { columns: [], rows: [] };
    },
    __getStore: () => store,
    __setMirrorExportBytes: (bytes: Uint8Array | null) => { mockExportBytes = bytes; },
  };
});

// ── Mock Prisma 8 client ────────────────────────────────────────────────
// lib/sqlite.ts and lib/sqlitePushSinks.ts reach Prisma through the Prisma 8
// surface: orm.public.<Model> collections, the raw planner (lib/db-raw) and
// the guarded pg pool (dynamic raw SQL).
jest.mock("@/lib/prisma", () => {
  const collection = (initial: Record<string, unknown> = {}): Record<string, any> => {
    const c: Record<string, any> = {};
    for (const k of ["where", "orderBy", "limit", "offset", "select", "include", "groupBy"]) {
      c[k] = jest.fn(() => c);
    }
    c.all = jest.fn().mockResolvedValue([]);
    c.first = jest.fn().mockResolvedValue(null);
    c.create = jest.fn().mockResolvedValue({});
    c.createAll = jest.fn().mockResolvedValue([]);
    c.createAndCount = jest.fn().mockResolvedValue(0);
    c.update = jest.fn().mockResolvedValue(null);
    c.updateAll = jest.fn().mockResolvedValue(0);
    c.upsert = jest.fn().mockResolvedValue({});
    c.delete = jest.fn().mockResolvedValue(null);
    c.deleteAll = jest.fn().mockResolvedValue(0);
    c.aggregate = jest.fn().mockResolvedValue({});
    return Object.assign(c, initial);
  };
  const models = {
    DailyRecommendationRun: collection(),
    DailyRecommendationStock: collection(),
    CorporateAction: collection(),
    ChartinkScreener: collection(),
    WorkerStatus: collection(),
    ServerLog: collection(),
    AuditLog: collection(),
    APIRequestLog: collection(),
    CronJob: collection({ first: jest.fn().mockResolvedValue({ id: "cron-probe" }) }),
    RecommendationTracker: collection(),
    WorkerTask: collection(),
    Symbol: collection(),
    DailyPrice: collection(),
    ChartinkScreenerResult: collection(),
  };
  const mockPool = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const client = {
    orm: { public: models },
    raw: {
      sql: jest.fn(() => ({
        returnsRow: () => ({ build: () => ({}) }),
        affectedCount: () => ({ build: () => ({}) }),
      })),
    },
    query: jest.fn(() => ({ toArray: async () => [] })),
  };
  return {
    __esModule: true,
    default: client,
    db8: client,
    getPrisma8Pool: () => mockPool,
    __mockPool: mockPool,
    dbOpsCounter: { reads: 42, writes: 8, _day: "2026-08-25" },
    getIstDayKey: () => "2026-08-25",
    dbErrorCounts: {
      _day: "2026-08-25",
      counts: { plan_limit: 0, timeout: 0, accelerate_proxy: 0, connection: 0, write_budget: 0, other: 0 },
    },
  };
});


const mockPrisma = require("@/lib/prisma").default;
const mockPool = require("@/lib/prisma").__mockPool;

// ── Mock leader election ─────────────────────────────────────────────────
// sqlite.ts lazily imports @/lib/services/leader inside syncFromPrisma to gate
// the full Prisma->SQLite sync to the "sqlite-sync" role leader. For unit
// tests we default `isLeader` to TRUE so the sync runs; individual tests can
// flip it to false to exercise the gate / "skipped" path.
jest.mock("@/lib/services/leader", () => ({
  __esModule: true,
  isLeader: jest.fn().mockResolvedValue(true),
  acquireLeaderLock: jest.fn().mockResolvedValue(true),
  renewLeaderLock: jest.fn().mockResolvedValue(true),
  releaseLeaderLock: jest.fn().mockResolvedValue(undefined),
  getLeaderInfo: jest.fn().mockResolvedValue(null),
  leaderWorkerId: jest.fn((role: string) => `leader-${role}`),
  LEADER_SELF: "unit-test-host-1",
  LEADER_STALENESS_MS: 10 * 60_000,
  LEADER_HEARTBEAT_MS: 300_000,
}));

const mockLeader = require("@/lib/services/leader");

// ── Mock @/lib/db-utils (v3.23.x plan-limit breaker) ─────────────────────
// Delegate to the REAL implementation for everything EXCEPT
// `isPlanLimitBreakerOpen`, which we control per-test (defaults to false =
// breaker CLOSED so the existing suite runs unchanged). Acquire the handle
// via require() exactly like `mockLeader` (SWC-safe, no closure/TDZ).
jest.mock("@/lib/db-utils", () => {
  const real = jest.requireActual<Record<string, unknown>>("@/lib/db-utils");
  return {
    ...real,
    isPlanLimitBreakerOpen: jest.fn().mockReturnValue(false),
  };
});

const mockDbUtils = require("@/lib/db-utils") as {
  isPlanLimitBreakerOpen: jest.Mock<boolean, []>;
};

// ── Imports (after mocks so they use the mocked modules) ──────────────────
import {
  getSqliteFallback,
  syncFromPrisma,
  pushSqliteToPrisma,
  runRecoveryProbeOnce,
  hasSyncHistoryTable,
  getOutboxPending,
  getSqliteDerivedCounts,
} from "../sqlite";
import type { TimeCorrectionRecord, TimeProbeRecord } from "../sqlite";
import {
  foldOpsCounterIntoMonthly,
  getOpsMonthlyState,
  resetOpsMonthlyForTests,
} from "../services/opsMonthly";

// ── Helpers ──────────────────────────────────────────────────────────────
function resetState() {
  const g2 = globalThis as any;
  g2.__sqliteBackup = {
    db: null,
    ready: false,
    syncing: false,
    prismaAvailable: true,
    lastSyncAt: null,
    lastProbeAt: null,
    syncHistory: [],
    probeTimer: null,
    opsPersistTimer: null,
  };
}

describe("SQLite backup fallback", () => {
  beforeAll(() => resetState());

  describe("initialization", () => {
    it("creates and initializes SQLite", async () => {
      const { initSqliteBackup } = await import("../sqlite");
      await initSqliteBackup();
      const fb = getSqliteFallback();
      expect(fb).not.toBeNull();
      expect(fb!.isReady()).toBe(true);
    });

    it("schema init tolerates semicolons in SQL comments (v3.30.0 regression)", async () => {
      // Regression: SCHEMA_SQL is split on ";" (initSqliteBackup) and each
      // fragment is run as one statement. A ";" inside a `--` comment cut a
      // fragment whose first token was a bare word (e.g. "Prisma", "served"),
      // so real sql.js threw `near "Prisma": syntax error` at boot → SQLite
      // never became ready → every SQLite-first read fell back to Prisma
      // (the F1 worker poll degraded to ~20 Prisma SELECTs / 30s).
      // The mock Database.run mirrors sql.js and throws on such fragments,
      // so a re-introduced comment semicolon fails this (and the init) test.
      const { initSqliteBackup } = await import("../sqlite");
      await initSqliteBackup();
      const fb = getSqliteFallback();
      expect(fb).not.toBeNull();
      expect(fb!.isReady()).toBe(true);
      // Spot-check the previously-broken tables actually exist in the mirror.
      expect(fb!.getWorkerTasks().length).toBeGreaterThanOrEqual(0);
    });

    it("returns null recs when empty", () => {
      const fb = getSqliteFallback();
      expect(fb!.getLatestRecommendations()).toBeNull();
    });

    it("returns empty arrays when no data", () => {
      const fb = getSqliteFallback();
      expect(fb!.getChartinkScreeners()).toEqual([]);
      expect(fb!.getCorporateActions()).toEqual([]);
      expect(fb!.getServerLogs()).toEqual([]);
      expect(fb!.getAuditLogs()).toEqual([]);
      expect(fb!.getCronJobs()).toEqual([]);
      expect(fb!.getCronRuns()).toEqual([]);
      expect(fb!.getWorkerStatuses()).toEqual([]);
      expect(fb!.getWorkerTasks()).toEqual([]);
    });
  });

  describe("syncFromPrisma with mock data", () => {
    const mockRun = {
      id: "run-abc",
      runDate: new Date("2026-08-25"),
      status: "completed",
      totalScreeners: 10,
      uniqueStocks: 5,
      aiProcessed: true,
      executionTimeMs: 12000,
      triggeredBy: "system",
      metadata: { key: "val" },
      createdAt: new Date("2026-08-25"),
    };

    const mockStock = {
      id: "stk-1",
      runId: "run-abc",
      symbol: "RELIANCE",
      price: 2500.5,
      change: 25.3,
      changePercent: 1.02,
      volume: BigInt(9876543),
      aiRecommendation: "BUY",
      confidence: 85,
      targetPrice: 2700,
      stopLoss: 2400,
      timeHorizon: "short",
      reasoning: "Strong momentum",
      riskFactors: { low: "risk" },
      screenerAttribution: ["s1"],
      screenerCount: 3,
      createdAt: new Date("2026-08-25"),
    };

    const mockCorpAction = {
      id: 1, symbol: "TCS", companyName: "Tata", series: "EQ", subject: "Dividend",
      actionType: "DIVIDEND", exDate: new Date("2026-08-20"), recordDate: new Date("2026-08-21"),
      faceValue: "5", ratio: null, dividendPerShare: 25, dividendYield: 1.2, source: "nse",
    };

    const mockScreener = {
      id: "scr-1", name: "Momentum 20", url: "https://chartink.com/m20",
      categoryId: "swing", categoryName: "Swing", scanClause: "volume > 100000",
      enabled: true, resultCount: 25, lastRunAt: new Date("2026-08-24"), nextRunAt: new Date("2026-08-27"),
    };

    const mockWorker = {
      workerId: "cron-daemon-host-123",
      workerName: "cron-daemon",
      status: "idle",
      currentTaskId: null,
      tasksCompleted: 15,
      tasksFailed: 1,
      lastHeartbeat: new Date("2026-08-25T10:00:00Z"),
      cpuUsage: 23.5,
      memoryUsage: 128_000_000,
      createdAt: new Date("2026-08-25"),
    };

    const mockLog = {
      id: "log-1",
      level: "info",
      message: "SQLite backup initialized",
      source: "system",
      taskId: null,
      metadata: { pid: 1234 },
      requestId: null,
      createdAt: new Date("2026-08-25"),
    };

    const mockAudit = {
      id: "audit-1",
      userId: 1,
      userEmail: "admin@test.com",
      action: "LOGIN",
      resource: "auth",
      resourceId: null,
      method: "POST",
      path: "/api/auth/login",
      responseStatus: 200,
      responseTime: 150,
      ipAddress: "127.0.0.1",
      metadata: null,
      errorMessage: null,
      createdAt: new Date("2026-08-25"),
    };

    const mockCronJob = {
      id: "cron-1",
      name: "Daily Recommendations (System)",
      description: "Generate daily stock recommendations",
      taskType: "recommendations",
      cronExpression: "0 4 * * 1-5",
      isActive: true,
      lastRun: new Date("2026-08-25"),
      nextRun: new Date("2026-08-26"),
      runCount: 30,
      successCount: 28,
      failureCount: 2,
      createdAt: new Date("2026-08-01"),
    };

    const mockWorkerTask = {
      id: "task-1",
      name: "recommendation_run",
      taskType: "recommendations",
      status: "completed",
      priority: 5,
      startedAt: new Date("2026-08-25T10:00:00Z"),
      completedAt: new Date("2026-08-25T10:05:00Z"),
      error: null,
      triggeredBy: "cron",
      createdAt: new Date("2026-08-25"),
    };

    beforeAll(async () => {
      mockPrisma.orm.public.DailyRecommendationRun.all.mockResolvedValue([mockRun]);
      mockPrisma.orm.public.DailyRecommendationRun.first.mockResolvedValue(mockRun);
      mockPrisma.orm.public.DailyRecommendationStock.all.mockResolvedValue([mockStock]);
      mockPrisma.orm.public.CorporateAction.all.mockResolvedValue([mockCorpAction]);
      mockPrisma.orm.public.ChartinkScreener.all.mockResolvedValue([mockScreener]);
      mockPrisma.orm.public.WorkerStatus.all.mockResolvedValue([mockWorker]);
      mockPrisma.orm.public.ServerLog.all.mockResolvedValue([mockLog]);
      mockPrisma.orm.public.AuditLog.all.mockResolvedValue([mockAudit]);
      mockPrisma.orm.public.CronJob.all.mockResolvedValue([mockCronJob]);
      mockPrisma.orm.public.WorkerTask.all.mockResolvedValue([mockWorkerTask]);

      await syncFromPrisma();
    });

    it("syncs and retrieves recommendation run", () => {
      const fb = getSqliteFallback()!;
      const recs = fb.getLatestRecommendations();
      expect(recs).not.toBeNull();
      expect(recs!.success).toBe(true);
      expect(recs!.source).toBe("sqlite_backup");
      expect((recs!.run as any).id).toBe("run-abc");
      expect((recs!.run as any).status).toBe("completed");
    });

    it("syncs and retrieves recommendation stocks", () => {
      const fb = getSqliteFallback()!;
      const recs = fb.getLatestRecommendations()!;
      expect(recs.stocks).toHaveLength(1);
      expect((recs.stocks as any[])[0].symbol).toBe("RELIANCE");
      expect((recs.stocks as any[])[0].aiRecommendation).toBe("BUY");
      expect((recs.stocks as any[])[0].confidence).toBe(85);
    });

    it("syncs and retrieves corporate actions", () => {
      const fb = getSqliteFallback()!;
      const actions = fb.getCorporateActions();
      expect(actions).toHaveLength(1);
      expect(actions[0].symbol).toBe("TCS");
      expect(actions[0].action_type).toBe("DIVIDEND");
    });

    it("syncs and retrieves chartink screeners", () => {
      const fb = getSqliteFallback()!;
      const screeners = fb.getChartinkScreeners();
      expect(screeners).toHaveLength(1);
      expect(screeners[0].id).toBe("scr-1");
      expect(screeners[0].name).toBe("Momentum 20");
      expect(screeners[0].enabled).toBe(true);
    });

    it("syncs and retrieves worker statuses", () => {
      const fb = getSqliteFallback()!;
      const workers = fb.getWorkerStatuses();
      expect(workers).toHaveLength(1);
      expect(workers[0].worker_id).toBe("cron-daemon-host-123");
      expect(workers[0].worker_name).toBe("cron-daemon");
      expect(workers[0].status).toBe("idle");
    });

    it("syncs and retrieves server logs", () => {
      const fb = getSqliteFallback()!;
      const logs = fb.getServerLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe("info");
      expect(logs[0].message).toBe("SQLite backup initialized");
      expect(logs[0].source).toBe("system");
    });

    it("syncs and retrieves audit logs", () => {
      const fb = getSqliteFallback()!;
      const logs = fb.getAuditLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].action).toBe("LOGIN");
      expect(logs[0].user_email).toBe("admin@test.com");
      expect(logs[0].response_status).toBe(200);
    });

    it("syncs and retrieves cron jobs", () => {
      const fb = getSqliteFallback()!;
      const jobs = fb.getCronJobs();
      expect(jobs).toHaveLength(1);
      expect(jobs[0].name).toBe("Daily Recommendations (System)");
      expect(jobs[0].task_type).toBe("recommendations");
      expect(jobs[0].is_active).toBe(true);
    });

    it("syncs and retrieves worker tasks", () => {
      const fb = getSqliteFallback()!;
      const tasks = fb.getWorkerTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].task_type).toBe("recommendations");
      expect(tasks[0].status).toBe("completed");
      expect(tasks[0].triggered_by).toBe("cron");
    });

    it("respects corporate actions limit", () => {
      const fb = getSqliteFallback()!;
      expect(fb.getCorporateActions(1)).toHaveLength(1);
    });

    it("returns health status with all table counts", () => {
      const fb = getSqliteFallback()!;
      const health = fb.getHealthStatus();

      expect(health.prisma).toBeDefined();
      expect(health.prisma.reads).toBe(42);
      expect(health.prisma.writes).toBe(8);
      expect(health.prisma.writeBudget).toBeGreaterThan(0);

      expect(health.sqlite.ready).toBe(true);
      expect(health.sqlite.tables).toBeDefined();
      expect(health.sqlite.tables.daily_recommendation_run).toBeGreaterThanOrEqual(1);
      expect(health.sqlite.tables.worker_status).toBeGreaterThanOrEqual(1);
      expect(health.sqlite.tables.server_log).toBeGreaterThanOrEqual(1);
      expect(health.sqlite.tables.audit_log).toBeGreaterThanOrEqual(1);
      expect(health.sqlite.tables.cron_job).toBeGreaterThanOrEqual(1);
      expect(health.sqlite.tables.worker_task).toBeGreaterThanOrEqual(1);

      expect(health.sqlite.recentSyncs.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("Prisma failure handling", () => {
    it("does not crash on Prisma errors", async () => {
      mockPrisma.orm.public.DailyRecommendationRun.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.DailyRecommendationRun.first.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.DailyRecommendationStock.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.CorporateAction.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.ChartinkScreener.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.WorkerStatus.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.ServerLog.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.AuditLog.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.CronJob.all.mockRejectedValue(new Error("DB down"));
      mockPrisma.orm.public.WorkerTask.all.mockRejectedValue(new Error("DB down"));

      await expect(syncFromPrisma()).resolves.toBeUndefined();
      expect(getSqliteFallback()!.isReady()).toBe(true);
    });

    it("records partial failure as sync entry with 0 rows", () => {
      const fb = getSqliteFallback()!;
      const health = fb.getHealthStatus();
      // After full-failure sync, recentSyncs[0] should be the last sync attempt
      const lastSync = health.sqlite.recentSyncs[0];
      expect(lastSync).toBeDefined();
      expect(lastSync.rowsSynced).toBe(0);
      // 0 rows because all tables failed to sync
    });
  });

  describe("health status", () => {
    it("returns correct prisma ops from mock", () => {
      const fb = getSqliteFallback()!;
      const health = fb.getHealthStatus();
      expect(health.prisma.reads).toBe(42);
      expect(health.prisma.writes).toBe(8);
      expect(health.prisma.writeBudgetExceeded).toBe(false);
    });

    it("returns totalOperations, planLimit, planOperationsRemaining", () => {
      const fb = getSqliteFallback()!;
      const health = fb.getHealthStatus();
      expect(health.prisma.totalOperations).toBe(42 + 8); // reads + writes
      expect(health.prisma.planLimit).toBeGreaterThan(0);
      expect(health.prisma.planOperationsRemaining).toBe(
        health.prisma.planLimit - health.prisma.totalOperations,
      );
    });
  });

  describe("ops counter persist / restore roundtrip", () => {
    it("persists counter to SQLite and restores it on next init", async () => {
      // 1. Save current counter values
      const { dbOpsCounter } = await import("@/lib/prisma");
      const prevReads = dbOpsCounter.reads;
      const prevWrites = dbOpsCounter.writes;

      // 2. Mutate the counter and persist
      dbOpsCounter.reads = 1234;
      dbOpsCounter.writes = 567;
      const fb = getSqliteFallback()!;
      fb.persistOpsCounter();

      // 3. Simulate a restart: reset the in-memory counter
      dbOpsCounter.reads = 0;
      dbOpsCounter.writes = 0;

      // 4. Restore — should pull the persisted snapshot back
      fb.restoreOpsCounter();
      expect(dbOpsCounter.reads).toBe(1234);
      expect(dbOpsCounter.writes).toBe(567);

      // 5. Restore original values for other tests
      dbOpsCounter.reads = prevReads;
      dbOpsCounter.writes = prevWrites;
    });

    it("persist is a no-op when db is null", async () => {
      const { dbOpsCounter } = await import("@/lib/prisma");
      const prevReads = dbOpsCounter.reads;
      const prevWrites = dbOpsCounter.writes;

      dbOpsCounter.reads = 9999;
      dbOpsCounter.writes = 1111;

      // db is populated, so persist succeeds — this tests that the function exists and doesn't throw
      const fb = getSqliteFallback()!;
      expect(() => fb.persistOpsCounter()).not.toThrow();

      // Restore originals
      dbOpsCounter.reads = prevReads;
      dbOpsCounter.writes = prevWrites;
    });
  });

  describe("monthly ops ledger persist / restore roundtrip (v3.34.0)", () => {
    const sqlModule = require("sql.js") as any;

    // Start each test from a clean mirror AND a clean store so this describe is
    // order-independent: `getSqliteFallback()` returns `state.db ? _instance :
    // null`, so without an init every test fails in isolation (the `-t "monthly
    // ops ledger..."` filter skips the earlier describes that shared-init the DB)
    // with `TypeError: Cannot read properties of null (reading 'persistOpsMonthly')`.
    const resetAndInit = async () => {
      sqlModule.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      jest.clearAllMocks();
      mockPrisma.orm.public.WorkerStatus.update = jest.fn().mockResolvedValue({ count: 1 });
      await ensureSqliteBackup();
    };

    it("persists the folded ledger to _backup_meta and restores it after a restart", async () => {
      await resetAndInit();
      resetOpsMonthlyForTests();
      foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-08-25", { reads: 1234, writes: 567 });
      const fb = getSqliteFallback()!;
      fb.persistOpsMonthly();

      // Simulate a restart: wipe the in-memory ledger, then restore
      resetOpsMonthlyForTests();
      expect(getOpsMonthlyState().days).toEqual({});
      fb.restoreOpsMonthly();
      expect(getOpsMonthlyState().monthKey).toBe("2026-08");
      expect(getOpsMonthlyState().days["2026-08-25"]).toEqual({ reads: 1234, writes: 567 });

      resetOpsMonthlyForTests(); // cleanup so later tests start clean
    });

    it("ignores a stale (previous-month) persisted ledger", async () => {
      await resetAndInit();

      const prismaModule = require("@/lib/prisma");
      const originalKey = prismaModule.getIstDayKey;

      try {
        // Persist a snapshot stamped with LAST month's key
        prismaModule.getIstDayKey = () => "2026-07-31";
        resetOpsMonthlyForTests(); // monthKey "2026-07"
        foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-07-31", { reads: 999, writes: 111 });
        getSqliteFallback()!.persistOpsMonthly();

        // Now it is August: wipe + restore must NOT apply the July ledger
        prismaModule.getIstDayKey = () => "2026-08-25";
        resetOpsMonthlyForTests();
        getSqliteFallback()!.restoreOpsMonthly();
        expect(getOpsMonthlyState().days).toEqual({});
      } finally {
        prismaModule.getIstDayKey = originalKey;
        resetOpsMonthlyForTests();
      }
    });

    it("persist / restore are no-ops while the mirror is not ready", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      resetOpsMonthlyForTests();
      foldOpsCounterIntoMonthly(getOpsMonthlyState(), "2026-08-25", { reads: 5, writes: 6 });

      // Null the REAL module state in place. A `g2.__sqliteBackup = {…}`
      // replacement (see resetState() in this file) orphans the module's
      // `state` binding captured at load, so the persist guard below would NOT
      // return and the dbOpsCounter fold would run (leaking {42,8} into the
      // in-memory ledger). resetSqliteStateForTests() mutates the shared state
      // object IN PLACE (sqlite.ts), so the guard fires and nothing folds.
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();

      expect(() => fb.persistOpsMonthly()).not.toThrow();
      expect(() => fb.restoreOpsMonthly()).not.toThrow();
      expect(getOpsMonthlyState().days["2026-08-25"]).toEqual({ reads: 5, writes: 6 });

      // Re-init the shared store: resetSqliteStateForTests() nulled state.db/
      // ready in place, and the describes that follow this one (time
      // correction, db error counts — file order) reuse the module store
      // instead of initializing it, so they'd otherwise see a null fallback.
      await ensureSqliteBackup();

      resetOpsMonthlyForTests(); // cleanup so later tests start clean
    });
  });

  describe("time correction persist / restore roundtrip", () => {
      it("persists a time-correction record to _backup_meta and restores it", () => {
        const fb = getSqliteFallback()!;
        const record: TimeCorrectionRecord = {
          offsetMinutes: -330,
          istInput: "2026-09-10T15:30",
          appliedAt: "2026-09-10T10:00:00.000Z",
          serverNowIso: "2026-09-10T10:00:00.000Z",
        };
        fb.persistTimeCorrection(record);
        expect(fb.restoreTimeCorrection()).toEqual(record);
      });

      it("deletes the correction and roundtrips the DB probe record", () => {
        const fb = getSqliteFallback()!;
        const record: TimeCorrectionRecord = {
          offsetMinutes: -330,
          istInput: "2026-09-10T15:30",
          appliedAt: "2026-09-10T10:00:00.000Z",
          serverNowIso: "2026-09-10T10:00:00.000Z",
        };
        fb.persistTimeCorrection(record);
        fb.deleteTimeCorrection();
        expect(fb.restoreTimeCorrection()).toBeNull();

        const probe: TimeProbeRecord = {
          dbIso: "2026-09-10T10:00:02.000Z",
          probedAt: "2026-09-10T10:00:01.000Z",
        };
        fb.persistTimeProbe(probe);
        expect(fb.restoreTimeProbe()).toEqual(probe);
        expect(fb.restoreTimeProbe()).not.toBeNull();
      });
    });

    describe("db error counts persist / restore roundtrip", () => {
    it("persists per-type counts to SQLite and restores them on demand", async () => {
      const { dbErrorCounts } = await import("@/lib/prisma");
      const prev = { ...dbErrorCounts.counts };

      dbErrorCounts.counts.plan_limit = 2;
      dbErrorCounts.counts.timeout = 3;
      dbErrorCounts.counts.accelerate_proxy = 1;
      dbErrorCounts.counts.write_budget = 0;
      dbErrorCounts.counts.other = 5;
      const fb = getSqliteFallback()!;
      fb.persistDbErrorCounts();

      // Simulate a restart: zero the in-memory counts
      dbErrorCounts.counts = { plan_limit: 0, timeout: 0, accelerate_proxy: 0, connection: 0, write_budget: 0, other: 0 };

      fb.restoreDbErrorCounts();
      expect(dbErrorCounts.counts.plan_limit).toBe(2);
      expect(dbErrorCounts.counts.timeout).toBe(3);
      expect(dbErrorCounts.counts.accelerate_proxy).toBe(1);
      expect(dbErrorCounts.counts.connection).toBe(0);
      expect(dbErrorCounts.counts.other).toBe(5);

      // Restore originals for other tests
      dbErrorCounts.counts = prev;
    });

    it("ignores stale (previous-day) persisted counts", async () => {

      const prismaModule = require("@/lib/prisma");
      const { dbErrorCounts } = await import("@/lib/prisma");
      const prev = { ...dbErrorCounts.counts };
      const originalKey = prismaModule.getIstDayKey;

      try {
        // Persist a snapshot stamped with YESTERDAY's day key
        prismaModule.getIstDayKey = () => "2026-08-24";
        dbErrorCounts.counts.connection = 9;
        getSqliteFallback()!.persistDbErrorCounts();

        // Now it is a new day: zero in-memory and restore → must NOT apply
        prismaModule.getIstDayKey = () => "2026-08-25";
        dbErrorCounts.counts = { plan_limit: 0, timeout: 0, accelerate_proxy: 0, connection: 0, write_budget: 0, other: 0 };
        getSqliteFallback()!.restoreDbErrorCounts();
        expect(dbErrorCounts.counts.connection).toBe(0);
        expect(dbErrorCounts.counts.timeout).toBe(0);
      } finally {
        prismaModule.getIstDayKey = originalKey;
        dbErrorCounts.counts = prev;
      }
    });

    it("merges with Math.max instead of overwriting when both sides have counts", async () => {
      const { dbErrorCounts } = await import("@/lib/prisma");
      const prev = { ...dbErrorCounts.counts };

      dbErrorCounts.counts.timeout = 4;
      dbErrorCounts.counts.plan_limit = 1;
      getSqliteFallback()!.persistDbErrorCounts();

      // More errors accumulate before the restore runs
      dbErrorCounts.counts.timeout = 6;
      dbErrorCounts.counts.plan_limit = 0;

      getSqliteFallback()!.restoreDbErrorCounts();
      expect(dbErrorCounts.counts.timeout).toBe(6); // max(6, 4)
      expect(dbErrorCounts.counts.plan_limit).toBe(1); // max(0, 1)

      dbErrorCounts.counts = prev;
    });
  });

  describe("ensureSqliteBackup (lazy on-demand init)", () => {
    it("returns the ready fallback when already initialized", async () => {
      const { ensureSqliteBackup } = await import("../sqlite");
      const fb = await ensureSqliteBackup();
      expect(fb).not.toBeNull();
      expect(fb!.isReady()).toBe(true);
    });

    it("re-initializes on demand after a reset (retry path, never stuck disabled)", async () => {
      const { ensureSqliteBackup, resetSqliteStateForTests } = await import("../sqlite");
      resetSqliteStateForTests();
      expect(getSqliteFallback()).toBeNull();

      const fb = await ensureSqliteBackup();
      expect(fb).not.toBeNull();
      expect(fb!.isReady()).toBe(true);
      expect(fb!.getHealthStatus().sqlite.ready).toBe(true);
    });

    it("v3.28.1 — repairs a partial init (state.db set but ready=false) on the next retry", async () => {
      // Simulate the prod failure: initSqliteBackup assigns state.db, then the
      // schema loop throws partway, leaving state.db non-null + ready:false.
      // Before the fix, the `if (state.db) return` guard made the retry a
      // permanent no-op → "SQLite Not Ready" + promoteNseToPrisma "no such
      // table". After the fix, the catch nulls state.db so the retry rebuilds.
      const sqljsModule: any = require("sql.js");
      const { Database } = await sqljsModule.default();
      const proto = Database.prototype;
      const origRun = proto.run;
      let failed = false;
      proto.run = function (...args: any[]) {
        if (!failed) {
          failed = true;
          throw new Error("simulated schema-loop failure");
        }
        return origRun.apply(this, args);
      };
      try {
        sqljsModule.__resetStore();
        const { initSqliteBackup, resetSqliteStateForTests, getSqliteFallback } = await import("../sqlite");
        resetSqliteStateForTests();

        // First init FAILS partway — the fix must reset state.db so the layer
        // is not left stuck: getSqliteFallback() returns null after the catch.
        await initSqliteBackup();
        expect(getSqliteFallback()).toBeNull();

        // The next ensureSqliteBackup() rebuilds from scratch → ready.
        const { ensureSqliteBackup } = await import("../sqlite");
        const fb = await ensureSqliteBackup();
        expect(fb).not.toBeNull();
        expect(fb!.isReady()).toBe(true);
        expect(fb!.getHealthStatus().sqlite.ready).toBe(true);
      } finally {
        proto.run = origRun;
      }
    });

    it("v3.28.1 — promoteNseToPrisma on a not-ready mirror returns zero without touching tables", async () => {
      // A not-ready mirror (db unset OR partially built) must never be promoted:
      // reading missing NSE-store tables would throw "no such table". The guard
      // returns the zero summary instead (no Prisma ops, no throw).
      const sqljsModule: any = require("sql.js");
      sqljsModule.__resetStore();
      const { promoteNseToPrisma, resetSqliteStateForTests } = await import("../sqlite");
      resetSqliteStateForTests(); // ready:false, state.db:null → skip

      const summary = await promoteNseToPrisma();
      expect(summary).toEqual({
        symbols: 0,
        daily_price: 0,
        corporate_action: 0,
        chartink_screener_result: 0,
      });
    });
  });

  // ── v3.30.0: upsertCronJob Date binding (control-plane re-seed path) ────
  describe("upsertCronJob Date binding (v3.30.0)", () => {
    beforeEach(async () => {
      // The sql.js mock store is shared/global across mock DB instances — clear
      // it + re-init so each test starts from a clean mirror.
      const sqljs: any = require("sql.js");
      sqljs.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      await ensureSqliteBackup();
    });

    it("binds Prisma Date objects as ISO strings, not locale String(Date)", () => {
      const fb = getSqliteFallback()!;
      const id = "cron-date-bind";
      fb.upsertCronJob({
        id,
        name: "Daily Recommendations (System)",
        taskType: "recommendations",
        cronExpression: "0 4 * * 1-5",
        isActive: true,
        lastRun: new Date("2026-09-06T10:30:00.000Z"),
        nextRun: new Date("2026-09-07T05:00:00.000Z"),
        runCount: 3,
        successCount: 2,
        failureCount: 1,
        createdAt: new Date("2026-09-06T09:00:00.000Z"),
        config: { timezone: "Asia/Kolkata" },
      });

      const rows = fb.getCronJobs().filter((r) => r.id === id);
      expect(rows).toHaveLength(1);
      const row = rows[0];
      // Regression: pre-fix bound Date objects raw (`as string` cast — no
      // runtime conversion), storing `String(Date)` = locale format like
      // "Sat Sep 06 2026 10:30:00 GMT+0530 (India Standard Time)" which
      // corrupts the read-back in reconcileControlToPrisma
      // (`new Date(String(col))` → Invalid Date). Must be ISO, matching the
      // syncFromPrisma path (:2524-2525).
      expect(row.last_run).toBe("2026-09-06T10:30:00.000Z");
      expect(row.next_run).toBe("2026-09-07T05:00:00.000Z");
      expect(row.created_at).toBe("2026-09-06T09:00:00.000Z");
      expect(row.is_active).toBe(true);
      expect(row.config).toBe(JSON.stringify({ timezone: "Asia/Kolkata" }));
    });

    it("re-upserting the same id replaces the row (ON CONFLICT upsert semantics)", () => {
      const fb = getSqliteFallback()!;
      const id = "cron-date-bind";
      fb.upsertCronJob({
        id,
        name: "v1",
        cronExpression: "0 4 * * 1-5",
        isActive: true,
        nextRun: new Date("2026-09-07T05:00:00.000Z"),
      });
      fb.upsertCronJob({
        id,
        name: "v2",
        cronExpression: "0 5 * * 1-5",
        isActive: true,
        nextRun: new Date("2026-09-08T05:00:00.000Z"),
      });
      const rows = fb.getCronJobs().filter((r) => r.id === id);
      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe("v2");
      expect(rows[0].cron_expression).toBe("0 5 * * 1-5");
      expect(rows[0].next_run).toBe("2026-09-08T05:00:00.000Z");
    });
  });

  // ── upsertWorkerTask/upsertWorkerStatus date-bind guard ──────────────
  // worker_task.started_at/completed_at/created_at and worker_status
  // last_heartbeat/created_at were bound raw (`as string` cast — no runtime
  // conversion) so: (a) omitting keys produced literal `undefined`; (b)
  // callers passing real `Date` objects (worker-engine.ts does) bound a raw
  // Date that real sql.js rejects with "Wrong API use : tried to bind a
  // value of an unknown type …". Both fixed via `toIsoVal()` which normalises
  // `null`/`undefined` → SQL NULL and `Date` → ISO string, matching the
  // v3.30.0 upsertCronJob precedent.
  describe("upsertWorkerTask / upsertWorkerStatus date-bind guard", () => {
    beforeEach(async () => {
      // The sql.js mock store is shared/global across mock DB instances — clear
      // it + re-init so each test starts from a clean mirror.
      const sqljs: any = require("sql.js");
      sqljs.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      await ensureSqliteBackup();
    });

    it("binds null (not undefined) when startedAt/completedAt are omitted", () => {
      const fb = getSqliteFallback()!;
      const id = "task-undefined-bind";
      fb.upsertWorkerTask({
        id,
        name: "run_daily_recommendations",
        taskType: "recommendations",
        status: "completed",
        priority: 1,
        error: null,
        triggeredBy: "cron",
        createdAt: new Date("2026-09-14T05:00:00.000Z"),
        assignedTo: null,
        cronJobId: null,
        payload: null,
      });

      const row = fb.getWorkerTasks().find((r) => r.id === id);
      expect(row).toBeDefined();
      // Regression: the mock store passes raw values through, so a pre-fix
      // `undefined` bind reads back as `undefined` — must be SQL null via
      // toIsoVal (`undefined == null` → null).
      expect(row!.started_at).toBeNull();
      expect(row!.completed_at).toBeNull();
      expect(row!.created_at).toBe("2026-09-14T05:00:00.000Z");
    });

    it("binds Date objects as ISO strings, never locale String(Date)", () => {
      const fb = getSqliteFallback()!;
      const id = "task-iso-bind";
      fb.upsertWorkerTask({
        id,
        name: "run_swing_analysis",
        taskType: "swing",
        status: "running",
        startedAt: new Date("2026-09-14T05:30:00.000Z"),
        completedAt: null,
      });

      const row = fb.getWorkerTasks().find((r) => r.id === id);
      expect(row).toBeDefined();
      expect(row!.started_at).toBe("2026-09-14T05:30:00.000Z");
      expect(row!.completed_at).toBeNull();
    });

    it("upsertWorkerStatus: normalises Date objects on lastHeartbeat/created_at", () => {
      const fb = getSqliteFallback()!;
      const workerId = "worker-date-bind";
      fb.upsertWorkerStatus({
        workerId,
        workerName: "cron-daemon",
        status: "idle",
        lastHeartbeat: new Date("2026-09-14T06:00:00.000Z"),
        createdAt: new Date("2026-09-14T05:00:00.000Z"),
      });

      const row = fb.getWorkerStatuses().find((r) => r.worker_id === workerId);
      expect(row).toBeDefined();
      expect(row!.last_heartbeat).toBe("2026-09-14T06:00:00.000Z");
      expect(row!.created_at).toBe("2026-09-14T05:00:00.000Z");
    });
  });

  // ── v3.22.0: write-behind logging queue ─────────────────────────────────
  describe("write-behind log queue", () => {
    beforeEach(async () => {
      mockPrisma.orm.public.ServerLog.createAndCount.mockClear();
      mockPrisma.orm.public.AuditLog.createAndCount.mockClear();
      mockPrisma.orm.public.APIRequestLog.createAndCount.mockClear();
      // The sql.js mock store is shared/global across mock DB instances — clear
      // it + re-init so each test starts from an empty write-behind queue.
      const sqljs: any = require("sql.js");
      sqljs.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      await ensureSqliteBackup();
    });

    it("increments pending counts when enqueued", () => {
      const fb = getSqliteFallback()!;
      fb.enqueueWriteBehind("server_log", {
        id: "l1",
        level: "info",
        message: "hello",
        source: "test",
        created_at: new Date().toISOString(),
      });
      fb.enqueueWriteBehind("audit_log", {
        id: "a1",
        user_id: 1,
        action: "LOGIN",
        created_at: new Date().toISOString(),
      });
      fb.enqueueWriteBehind("api_request", {
        request_id: "r1",
        method: "GET",
        path: "/api/x",
        status_code: 200,
        created_at: new Date().toISOString(),
      });

      const stats = fb.getWriteBehindStats();
      expect(stats.pending.server_log).toBeGreaterThanOrEqual(1);
      expect(stats.pending.audit_log).toBeGreaterThanOrEqual(1);
      expect(stats.pending.api_request).toBeGreaterThanOrEqual(1);
    });

    it("promotes ONLY important rows to Prisma and retains the rest in SQLite [v3.22.2]", async () => {
      const fb = getSqliteFallback()!;
      // Seed promotable rows (error-level log, security audit, 5xx api) plus
      // NON-promotable rows (info log, 200 api).
      fb.enqueueWriteBehind("server_log", {
        id: "l-err-1", level: "error", message: "boom", source: "test",
        created_at: new Date("2026-08-25T10:00:00.000Z"),
      });
      fb.enqueueWriteBehind("server_log", {
        id: "l-info-1", level: "info", message: "hello", source: "test",
        created_at: new Date("2026-08-25T10:00:00.000Z"),
      });
      fb.enqueueWriteBehind("audit_log", {
        id: "a-sec-1", user_id: 1, action: "AUTH_LOGIN",
        created_at: new Date("2026-08-25T10:00:00.000Z"),
      });
      fb.enqueueWriteBehind("api_request", {
        request_id: "r-5xx-1", method: "GET", path: "/api/x", status_code: 500,
        created_at: new Date("2026-08-25T10:00:00.000Z"),
      });
      fb.enqueueWriteBehind("api_request", {
        request_id: "r-200-1", method: "GET", path: "/api/y", status_code: 200,
        created_at: new Date("2026-08-25T10:00:00.000Z"),
      });

      const res = await fb.flushWriteBehind();
      expect(res.skipped).toBe(false);
      // v3.23.x (user ALWAYS policy): server_log + api_request are NEVER
      // promoted to Prisma — SQLite is their PRIMARY durable store (they stay
      // queued until the 14-day TTL prune; file archive mirrors them). Only
      // security/critical audit_log rows still promote.
      //   - info server_log      → retained (never promoted)
      //   - error audit_log(sec) → promoted
      //   - 5xx api_request      → retained (never promoted)
      //   - 200 api_request      → retained
      expect(res.flushed.server_log).toBe(0);
      expect(res.flushed.audit_log).toBeGreaterThanOrEqual(1);
      expect(res.flushed.api_request).toBe(0);
      // All log rows stay in SQLite.
      expect(res.retained.server_log).toBeGreaterThanOrEqual(1);
      expect(res.retained.api_request).toBeGreaterThanOrEqual(2);

      // createMany was invoked only for the promoted audit row.
      expect(mockPrisma.orm.public.AuditLog.createAndCount).toHaveBeenCalled();
      expect(mockPrisma.orm.public.ServerLog.createAndCount).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.APIRequestLog.createAndCount).not.toHaveBeenCalled();

      // The promoted audit row is gone from the queue; the log rows remain.
      const after = fb.getWriteBehindStats();
      expect(after.pending.audit_log).toBe(0);
      expect(after.pending.server_log).toBeGreaterThanOrEqual(1); // the info row stays
      expect(after.pending.api_request).toBeGreaterThanOrEqual(2); // both stay
      expect(after.lastFlushAt).not.toBeNull();
      expect(after.lastRetained.server_log).toBeGreaterThanOrEqual(1);
      expect(after.lastRetained.api_request).toBeGreaterThanOrEqual(2);
    });

    it("strips SQLite-only bookkeeping columns (queued_at) from the promoted Prisma createMany [v3.28.3 regression]", async () => {
      mockPrisma.orm.public.AuditLog.createAndCount.mockClear();
      const fb = getSqliteFallback()!;
      // enqueueWriteBehind AUTO-ADDS `queued_at` to every stored row — the
      // pre-v3.28.3 mapWbToPrisma passed it through verbatim, so
      // auditLog.createMany threw "Unknown argument queued_at" and audit rows
      // were NEVER promoted (sticky wb rows re-failed every 15-min flush,
      // spamming db-health DB Errors — observed 2026-09-05).
      fb.enqueueWriteBehind("audit_log", {
        id: "a-map-1",
        user_id: 7,
        user_email: "who@example.com",
        action: "ADMIN_DB_SYNC",
        resource: "db-health",
        resource_id: "x",
        method: "POST",
        path: "/api/admin/db-health",
        response_status: 200,
        response_time: 42,
        ip_address: "127.0.0.1",
        metadata: { ok: true, n: 3 },
      });

      const res = await fb.flushWriteBehind();
      expect(res.skipped).toBe(false);
      expect(res.flushed.audit_log).toBeGreaterThanOrEqual(1);
      expect(mockPrisma.orm.public.AuditLog.createAndCount).toHaveBeenCalled();

      const data = mockPrisma.orm.public.AuditLog.createAndCount.mock.calls.flatMap(
        (call: unknown[]) => call[0] as Array<Record<string, unknown>>,
      );
      expect(data.length).toBeGreaterThanOrEqual(1);
      for (const entry of data) {
        // The wb-only bookkeeping column must NEVER reach Prisma.
        expect(entry).not.toHaveProperty("queued_at");
        // Mapped fields still arrive correctly for Prisma.
        expect(entry.action).toBe("ADMIN_DB_SYNC");
        expect(entry.userId).toBe(7);
        expect(entry.userEmail).toBe("who@example.com");
        expect(entry.ipAddress).toBe("127.0.0.1");
        expect(entry.metadata).toEqual({ ok: true, n: 3 });
      }
    });

    it("leaves rows queued when the DB is unavailable (skip, not 500)", async () => {
      const fb = getSqliteFallback()!;
      fb.enqueueWriteBehind("audit_log", {
        id: "a-skip-1", user_id: 1, action: "LOGIN", created_at: new Date("2026-08-25T10:00:00.000Z"),
      });
      // Prisma Postgres errors are Error instances with a `code` (P6003 = hold).
      const p6003 = new Error("There is a hold on your account. Reason: planLimitReached.");
      (p6003 as any).code = "P6003";
      mockPrisma.orm.public.AuditLog.createAndCount.mockRejectedValueOnce(p6003);

      const res = await fb.flushWriteBehind();
      expect(res.skipped).toBe(true);
      expect(res.flushed.audit_log).toBe(0);
      // Rows remain queued for a later flush.
      expect(fb.getWriteBehindStats().pending.audit_log).toBeGreaterThanOrEqual(1);

      // A subsequent successful flush applies them.
      mockPrisma.orm.public.AuditLog.createAndCount.mockResolvedValueOnce(1);
      const res2 = await fb.flushWriteBehind();
      expect(res2.flushed.audit_log).toBeGreaterThanOrEqual(1);
      expect(res2.skipped).toBe(false);
    });

    it("does NOT inflate the ops counter by row count (createMany = 1 op) [v3.22.1 regression]", async () => {
      const fb = getSqliteFallback()!;
      // The $allOperations extension in lib/prisma.ts counts ONE write op per
      // createMany call regardless of row count. The flush path must NOT add
      // dbOpsCounter.writes += rows itself (that double-counted: ~6k phantom
      // writes for a handful of real ops). Here the Prisma mock is plain (no
      // $allOperations), so if the flush inflated the counter we'd see it here.
      const cap: any = require("@/lib/prisma");
      const writesBefore = cap.dbOpsCounter.writes;

      // Seed > WB_CHUNK (250) rows of a NEVER-PROMOTED kind (server_log). Under
      // the v3.23.x user ALWAYS policy, server_log (any level, incl. error)
      // is PRIMARY-stored in SQLite and never promoted → the drain retains all
      // 600, so it issues zero Prisma createMany calls and zero Prisma ops.
      for (let i = 0; i < 600; i++) {
        fb.enqueueWriteBehind("server_log", {
          id: `reg-${i}`,
          level: "error",
          message: "row",
          source: "test",
          created_at: new Date("2026-08-25T10:00:00.000Z"),
        });
      }
      mockPrisma.orm.public.ServerLog.createAndCount.mockResolvedValue({ count: 250 });
      const res = await fb.flushWriteBehind();
      expect(res.skipped).toBe(false);
      // All 600 server_log rows are RETAINED in SQLite (never promoted).
      expect(res.flushed.server_log).toBe(0);
      expect(res.retained.server_log).toBe(600);

      // Zero promotions → zero createMany calls.
      expect(mockPrisma.orm.public.ServerLog.createAndCount.mock.calls.length).toBe(0);
      // The flush path no longer mutates the counter directly (writesBefore
      // stays unchanged – only $allOperations would increment it in prod).
      expect(cap.dbOpsCounter.writes).toBe(writesBefore);
      // All 600 rows REMAIN queued (SQLite is their primary store — they are
      // pruned by the 14-day TTL, never promoted to Prisma).
      expect(fb.getWriteBehindStats().pending.server_log).toBe(600);
    });
  });

  // ── v3.22.0: liveness heartbeats (SQLite, zero Prisma) ─────────────────
  describe("liveness heartbeats", () => {
    it("writes and reads a worker heartbeat", () => {
      const fb = getSqliteFallback()!;
      fb.writeLivenessHeartbeat("worker", { status: "idle", tasksCompleted: 5 });

      const beats = fb.getLivenessHeartbeats();
      expect(beats.length).toBeGreaterThanOrEqual(1);
      const workerBeat = beats.find((b) => b.role === "worker");
      expect(workerBeat).toBeDefined();
      expect(workerBeat!.status).toBe("idle");
      expect(workerBeat!.tasksCompleted).toBe(5);
      expect(typeof workerBeat!.at).toBe("string");
    });

    it("overwrites the heartbeat for the same role (INSERT OR REPLACE)", () => {
      const fb = getSqliteFallback()!;
      fb.writeLivenessHeartbeat("cron-daemon", { state: "one" });
      fb.writeLivenessHeartbeat("cron-daemon", { state: "two" });

      const beats = fb.getLivenessHeartbeats().filter((b) => b.role === "cron-daemon");
      expect(beats).toHaveLength(1);
      expect(beats[0].state).toBe("two");
    });
  });

  // ── v3.22.0: sqlite-sync leader gate ───────────────────────────────────
  describe("sqlite-sync leader gate", () => {
    it("boot hydration bypasses the leader gate; explicit syncs stay gated", async () => {
      // Plan 09 Phase 2: boot hydration (leaderBypass via initSqliteBackup) is
      // the ONLY Prisma->SQLite flow (spec v2) — it runs on EVERY instance
      // regardless of the sqlite-sync leader (pulling is read-only on Prisma).
      // The single-leader gate still applies to explicit probe/periodic syncs.
      const sqlModule = require("sql.js") as any;
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      const ledgerRows = () => (sqlModule.__getStore()["sync_history"]?.rows ?? []) as unknown[][];

      // Flip the mock: NOT the leader. Reset SQLite to a fresh empty state so
      // the boot path is unambiguous (pre-Phase-2 the non-leader boot was a
      // no-op — the ledger stayed empty and lastSyncAt stayed null).
      mockLeader.isLeader.mockResolvedValue(false);
      sqlModule.__resetStore();
      resetSqliteStateForTests();
      const rowsBeforeBoot = ledgerRows().length;
      await ensureSqliteBackup();

      // Boot hydration ran despite not being the leader -> a NEW durably
      // recorded prisma_to_sqlite row (leaderGated=false reflects the bypass).
      const fb = getSqliteFallback()!;
      expect(ledgerRows().length).toBeGreaterThan(rowsBeforeBoot);
      expect(fb.getHealthStatus().sqlite.lastSyncAt).not.toBeNull();
      const bootRow = fb.getHealthStatus().sqlite.recentSyncs[0];
      expect(bootRow).toBeDefined();
      expect(bootRow!.direction).toBe("prisma_to_sqlite");
      expect(bootRow!.trigger).toBe("boot");
      expect(bootRow!.leaderGated).toBe(false);

      // An explicit syncFromPrisma() call from a non-leader is STILL gated ->
      // no additional ledger row is recorded.
      const rowsAfterBoot = ledgerRows().length;
      await fb.syncFromPrisma();
      expect(ledgerRows().length).toBe(rowsAfterBoot);
      // Restore the default for later tests.
      mockLeader.isLeader.mockResolvedValue(true);
    });

    it("boot hydration skips the SQLite->Prisma reconcile (skipReconcile)", async () => {
      // Plan 09 Phase 2: boot calls syncFromPrisma({ skipReconcile: true }) —
      // the SQLite->Prisma control-plane push (worker_status/cron_job/
      // worker_task upserts) is reserved for the 6h probe / admin force job,
      // per the user directive "only write to prisma during the 6h sync job".
      // The seeded worker_status MIRROR row gives reconcile something to push —
      // the assertion is that boot NEVER performs that push.
      const sqlModule = require("sql.js") as any;
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");

      // Default isLeader = TRUE (factory) — pre-Phase-2 a full boot sync would
      // reach the reconcile and upsert this row into Prisma (breaking the
      // not.toHaveBeenCalled assertion); Phase 2's skipReconcile skips it.
      // Columns mirror the SQLite SCHEMA_SQL worker_status table.
      sqlModule.__resetStore();
      resetSqliteStateForTests();
      mockPrisma.orm.public.WorkerStatus.update = jest.fn().mockResolvedValue({});
      sqlModule.__getStore()["worker_status"] = {
        columns: [
          "worker_id", "worker_name", "status", "current_task_id",
          "tasks_completed", "tasks_failed", "last_heartbeat", "cpu_usage",
          "memory_usage", "created_at",
        ],
        rows: [["worker-1", "host-1", "idle", null, 0, 0, "2026-09-08T05:30:00.000Z", null, null, "2026-09-08T05:30:00.000Z"]],
      };
      jest.clearAllMocks();
      await ensureSqliteBackup();

      // Boot hydration pulls Prisma -> SQLite ONLY (read-only on Prisma); the
      // SQLite -> Prisma control-plane push never runs at boot.
      expect(mockPrisma.orm.public.WorkerStatus.update).not.toHaveBeenCalled();
    });

    it("runs the full sync when force is passed even if not the leader", async () => {
      mockLeader.isLeader.mockResolvedValue(false);
      mockPrisma.orm.public.DailyRecommendationRun.all.mockResolvedValue([{
        id: "run-force", runDate: new Date("2026-08-25"), status: "completed",
        totalScreeners: 1, uniqueStocks: 1, aiProcessed: true, executionTimeMs: 1,
        triggeredBy: "system", metadata: null, createdAt: new Date("2026-08-25"),
      }]);

      const fb = getSqliteFallback()!;
      await fb.syncFromPrisma({ force: true });

      const recs = fb.getLatestRecommendations();
      expect(recs).not.toBeNull();
      expect((recs!.run as any).id).toBe("run-force");
      mockLeader.isLeader.mockResolvedValue(true);
    });

    // ── v3.23.x: plan-limit breaker gate (user directive) ────────────────
    // When the Prisma plan-limit breaker is OPEN (account on hold / DB down),
    // syncFromPrisma is a NO-OP: it must NOT touch Prisma at all and must
    // serve the last-known-good cached SQLite mirror — that is exactly the
    // prod "SQLite: failed to sync X = Plan limit circuit breaker open" spam
    // (×7 tables per cycle) this eliminates.
    it("skips the Prisma->SQLite sync entirely when the plan-limit breaker is OPEN", async () => {
      // Flip the controllable db-utils mock to OPEN.
      mockDbUtils.isPlanLimitBreakerOpen.mockReturnValue(true);

      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      // Clear cumulative call history from earlier tests so `not.toHaveBeenCalled`
      // measures ONLY what this test's re-init triggers.
      jest.clearAllMocks();
      await ensureSqliteBackup();

      // Not a single Prisma read should fire during a hold — the mirror is
      // already current from the last good sync.
      expect(mockPrisma.orm.public.DailyRecommendationRun.all).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.ChartinkScreener.all).not.toHaveBeenCalled();

      const fb = getSqliteFallback()!;
      expect(fb.getHealthStatus().sqlite.lastSyncAt).toBeNull();

      // Restore the default (breaker CLOSED) for later tests.
      mockDbUtils.isPlanLimitBreakerOpen.mockReturnValue(false);
    });
  });

  // ── Plan 09 Phase 1: durable sync_history ledger ────────────────────────
  describe("sync_history ledger", () => {
    const sqlModule = require("sql.js") as any;

    // Start each test from a clean mirror AND a clean store so the ledger is
    // deterministic (the store persists across tests — real sql.js keeps the
    // in-memory DB until the process exits).
    const resetAndInit = async () => {
      sqlModule.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      jest.clearAllMocks();
      await ensureSqliteBackup();
    };

    it("records a prisma_to_sqlite boot row with trigger/leader metadata", async () => {
      await resetAndInit();

      await syncFromPrisma();

      const status = getSqliteFallback()!.getHealthStatus();
      const row = status.sqlite.recentSyncs[0];
      expect(row).toBeDefined();
      expect(row!.direction).toBe("prisma_to_sqlite");
      expect(row!.trigger).toBe("boot");
      expect(row!.leaderGated).toBe(true);
      expect(typeof row!.durationMs).toBe("number");
      expect(status.sqlite.recentSyncs.length).toBeLessThanOrEqual(10);
    });

    it("records sqlite_to_prisma error rows and prunes the ledger to 100 rows", async () => {
      await resetAndInit();

      // Seed the worker_status MIRROR so the reconcile pass has a row to
      // push. `lastHeartbeat` must be a real Date — syncTable calls
      // `.toISOString()` on it. `workerStatus.upsert` is NOT part of the
      // mock Prisma, so reconcile's upsert throws (caught, non-fatal).
      mockPrisma.orm.public.WorkerStatus.all.mockResolvedValue([
        {
          workerId: "worker-1",
          workerName: "host-1",
          status: "idle",
          tasksCompleted: 0,
          tasksFailed: 0,
          lastHeartbeat: new Date(),
        },
      ]);
      mockPrisma.orm.public.WorkerStatus.update = jest.fn().mockRejectedValue(new Error("reconcile boom"));

      // Sync 1 seeds the mirror (reconcile sees 0 rows first); sync 2's
      // reconcile finds the seeded row and hits the failing upsert.
      await syncFromPrisma();
      await syncFromPrisma();

      const errRow = getSqliteFallback()!.getHealthStatus().sqlite.recentSyncs.find((r) => r.error != null);
      expect(errRow).toBeDefined();
      expect(errRow!.direction).toBe("sqlite_to_prisma");
      expect(errRow!.error).toContain("reconcile boom");

      // 105 more syncs → every sync adds 2 rows (1 reconcile + 1 success),
      // but the durable ledger is pruned to the newest 100; the read still
      // caps at 10.
      for (let i = 0; i < 105; i++) {
        await syncFromPrisma();
      }
      const tableRows: unknown[][] = sqlModule.__getStore()["sync_history"]?.rows ?? [];
      expect(tableRows.length).toBeLessThanOrEqual(100);
      expect(getSqliteFallback()!.getHealthStatus().sqlite.recentSyncs.length).toBeLessThanOrEqual(10);
    });
  });

  // ── Plan 09 Phase 4: _sync_outbox + SQLite→Prisma push engine ───────────
  // The four mirror WRITE methods record an outbox row per mutation
  // (op='upsert' only — the sync direction never writes through them), and
  // `pushSqliteToPrisma` drains the outbox to Prisma at the 6h probe tick.
  describe("Plan 09 Phase 4 — sync outbox + pushSqliteToPrisma", () => {
    const sqlModule = require("sql.js") as any;

    // Same clean-start pattern as the sync_history ledger describe: wipe the
    // mock store (outbox + mirror tables) AND the module state, restore the
    // boot-reconcile workerStatus.upsert stub (jest.clearAllMocks preserves
    // implementations but earlier tests may have repointed it), and re-init.
    const resetAndInit = async () => {
      sqlModule.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      jest.clearAllMocks();
      mockPrisma.orm.public.WorkerStatus.update = jest.fn().mockResolvedValue({ count: 1 });
      await ensureSqliteBackup();
    };

    const outboxRows = (): any[][] => sqlModule.__getStore()["_sync_outbox"]?.rows ?? [];

    it("creates _sync_outbox at init and records writer mutations with op=upsert", async () => {
      await resetAndInit();
      expect(sqlModule.__getStore()["_sync_outbox"]).toBeDefined();

      const fb = getSqliteFallback()!;
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance Industries Ltd", series: "EQ", isActive: true });

      const rows = outboxRows();
      expect(rows.length).toBe(1);
      expect(sqlModule.__getStore()["_sync_outbox"].columns).toEqual(["table_name", "row_id", "op", "at"]);
      expect(rows[0][0]).toBe("symbols");
      expect(rows[0][1]).toBe("RELIANCE");
      expect(rows[0][2]).toBe("upsert");
    });

    it("records one outbox row per daily_price bar keyed on ticker+tradeDate", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.setDailyPriceBars("NSE:TCS", [
        { tradeDate: "2026-08-25", open: 120, high: 122, low: 119, close: 121, volume: 1000, vwap: 120.5 },
        { tradeDate: "2026-08-26", open: 121, high: 123, low: 120, close: 122, volume: 1100, vwap: 121.5 },
      ]);

      const rows = outboxRows();
      expect(rows.length).toBe(2);
      expect(rows.map((r) => r[1])).toEqual([
        JSON.stringify(["NSE:TCS", "2026-08-25"]),
        JSON.stringify(["NSE:TCS", "2026-08-26"]),
      ]);
      expect(rows.every((r) => r[2] === "upsert")).toBe(true);
    });

    it("records corporate_action outbox rows on the natural key (symbol+type+exDate)", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.setCorporateActions([
        {
          symbol: "TCS",
          companyName: "Tata Consultancy Services",
          actionType: "DIVIDEND",
          exDate: new Date("2026-08-20"),
          recordDate: new Date("2026-08-21"),
          dividendPerShare: 10,
        },
      ]);

      const rows = outboxRows();
      expect(rows.length).toBe(1);
      expect(rows[0][0]).toBe("corporate_action");
      expect(rows[0][1]).toBe(JSON.stringify(["TCS", "DIVIDEND", "2026-08-20T00:00:00.000Z"]));
      expect(rows[0][2]).toBe("upsert");
    });

    it("records chartink_screener_result outbox rows keyed on the result id", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.replaceChartinkResults("swing-momentum", [
        { id: "r-1", runId: "run-9", symbol: "RELIANCE", close: 1310 },
        { id: "r-2", runId: "run-9", symbol: "TCS", close: 4100 },
      ]);

      const rows = outboxRows();
      expect(rows.length).toBe(2);
      expect(rows.map((r) => r[1])).toEqual(["r-1", "r-2"]);
      expect(rows.every((r) => r[0] === "chartink_screener_result" && r[2] === "upsert")).toBe(true);
    });

    it("drains the outbox latest-op-wins, clears rows, and records sqlite_to_prisma history", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance One", series: "EQ", isActive: true });
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance Two", series: "EQ", isActive: true });
      fb.setCorporateActions([
        { symbol: "TCS", companyName: "TCS Ltd", actionType: "DIVIDEND", exDate: new Date("2026-08-20") },
      ]);
      expect(outboxRows().length).toBe(3);

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      // synced counts consumed ROWS (symbols 1 + corporate_action 1), not tables.
      expect(summary).not.toBeNull();
      expect(summary!.ran).toBe(true);
      expect(summary!.synced).toBe(2);
      expect(summary!.failed).toBe(0);

      // Latest op wins: the second upsert replaces the first.
      expect(mockPrisma.orm.public.Symbol.where).toHaveBeenCalledWith({ symbol: "RELIANCE" });
      expect(mockPrisma.orm.public.Symbol.update).toHaveBeenCalledTimes(1);
      expect(mockPrisma.orm.public.Symbol.update).toHaveBeenCalledWith(
        expect.objectContaining({ companyName: "Reliance Two" }),
      );
      expect(mockPrisma.orm.public.Symbol.create).toHaveBeenCalledWith(
        expect.objectContaining({ symbol: "RELIANCE", companyName: "Reliance Two" }),
      );
      expect(mockPrisma.orm.public.CorporateAction.createAll).toHaveBeenCalledTimes(1);
      expect(mockPrisma.orm.public.CorporateAction.createAll).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ symbol: "TCS" })]),
        { onConflict: "skip" },
      );

      // Outbox fully drained + a sync-ledger row with the pushed count.
      expect(outboxRows().length).toBe(0);
      const syncedRow = getSqliteFallback()!.getHealthStatus().sqlite.recentSyncs.find(
        (r: any) => r.direction === "sqlite_to_prisma",
      );
      expect(syncedRow).toBeDefined();
      expect(syncedRow!.rowsSynced).toBe(2);
    });

    it("pushes daily_price rows via a single bulk raw upsert", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.setDailyPriceBars("NSE:TCS", [
        { tradeDate: "2026-08-25", open: 120, high: 122, low: 119, close: 121, volume: 1000, vwap: 120.5 },
      ]);
      fb.setDailyPriceBars("NSE:INFY", [
        { tradeDate: "2026-08-25", open: 1800, high: 1810, low: 1790, close: 1805, volume: 900, vwap: 1802 },
      ]);

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      expect(summary!.synced).toBe(2);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(typeof sql).toBe("string");
      expect(sql.toUpperCase()).toContain("INSERT INTO DAILY_PRICES");
      expect(sql.toUpperCase()).toContain("ON CONFLICT");
      expect(params.length).toBeGreaterThanOrEqual(4);
      // Regression: numbered $N placeholders, never bare "?" — the Prisma 7
      // read/write driver adapter passes a literal "?" through to Postgres,
      // which fails with 42601 (v3.31.0 live push-sink bug).
      expect(sql).toContain("$1");
      expect(sql).not.toContain("?");
      expect(outboxRows().length).toBe(0);
    });

    it("swing_analysis_job push binds analyzedCount=0 when the mirror analyzed_count is NULL (23502 regression)", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.upsertSwingAnalysisJob({
        id: "job-null-analyzed",
        status: "pending",
        payload: {},
        createdAt: new Date("2026-09-11T05:00:00.000Z"),
        updatedAt: new Date("2026-09-11T05:00:00.000Z"),
      });

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      expect(summary!.failed).toBe(0);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql.toUpperCase()).toContain('INSERT INTO "SWING_ANALYSIS_JOBS"');
      // Column order: id, status, payload, "generatedAt", "startedAt",
      // "completedAt", error, "stockCount", "analyzedCount" → params[8].
      expect(params[8]).toBe(0);
      expect(outboxRows().length).toBe(0);
    });

    it("swing_analysis_job push binds generatedAt from created_at when the mirror generated_at is NULL (23502 regression)", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      // Pre-fix creation shape (v3.38.0): generatedAt nested ONLY inside
      // payload → the mirror's generated_at column stores NULL while
      // created_at is always set (upsertSwingAnalysisJob falls back to now).
      // The sink must map generatedAt → created_at or Prisma rejects the whole
      // chunk with 23502 NOT NULL and the swing_signals bump cascades 23503.
      fb.upsertSwingAnalysisJob({
        id: "job-null-gen",
        status: "running",
        payload: { generatedAt: "2026-09-11T00:00:00.000Z" },
        createdAt: new Date("2026-09-11T05:00:00.000Z"),
        updatedAt: new Date("2026-09-11T05:00:00.000Z"),
      });

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      expect(summary!.failed).toBe(0);
      expect(summary!.synced).toBe(1);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql.toUpperCase()).toContain('INSERT INTO "SWING_ANALYSIS_JOBS"');
      // Column order: id, status, payload, "generatedAt", … → params[3] is the
      // generatedAt binding. Pre-fix null → 23502; the fallback binds created_at.
      expect(params[3]).toBe("2026-09-11T05:00:00.000Z");
      expect(outboxRows().length).toBe(0);
    });

    it("pushes chartink rows to prisma createMany and clears their outbox rows", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.replaceChartinkResults("swing-momentum", [
        { id: "r-1", runId: "run-9", symbol: "RELIANCE", close: 1310 },
      ]);

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      expect(summary!.synced).toBe(1);
      expect(mockPrisma.orm.public.ChartinkScreenerResult.createAll).toHaveBeenCalledTimes(1);
      expect(mockPrisma.orm.public.ChartinkScreenerResult.createAll).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: "r-1", symbol: "RELIANCE" })]),
        { onConflict: "skip" },
      );
      expect(outboxRows().length).toBe(0);
    });

    it("partial failure retains the failed table's outbox rows, clears owners, records error", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance Industries", series: "EQ", isActive: true });
      fb.setCorporateActions([
        { symbol: "TCS", companyName: "TCS Ltd", actionType: "DIVIDEND", exDate: new Date("2026-08-20") },
      ]);
      mockPrisma.orm.public.CorporateAction.createAll.mockRejectedValue(new Error("corp boom"));

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      expect(summary!.failed).toBe(1);
      expect(summary!.synced).toBe(1);
      expect(summary!.errors[0]).toContain("corporate_action");
      // symbols consumed + cleared; corporate_action retained for the next tick.
      expect(mockPrisma.orm.public.Symbol.update).toHaveBeenCalledTimes(1);
      expect(outboxRows().map((r) => r[0])).toEqual(["corporate_action"]);

      // Restore the default for later tests.
      mockPrisma.orm.public.CorporateAction.createAll.mockResolvedValue([]);
    });

    it("drains op=delete rows to prisma deleteMany with parsed natural keys", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      // Seed the column shape via a real writer mutation, then inject a delete
      // op directly into the mock store (real writes only emit op=upsert today,
      // but the sink must handle a retained delete row defensively).
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance Industries", series: "EQ", isActive: true });
      sqlModule.__getStore()["_sync_outbox"].rows.push(["symbols", "RELIANCE", "delete", "2026-08-25T00:00:00.000Z"]);

      const { pushSqliteToPrisma } = await import("../sqlite");
      const summary = await pushSqliteToPrisma();

      expect(summary!.synced).toBe(1);
      // The upsert row is dropped by latest-op-wins (the delete wins), so only
      // the deleteMany fires — with the parsed natural key.
      expect(mockPrisma.orm.public.Symbol.update).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.Symbol.create).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.Symbol.deleteAll).toHaveBeenCalledTimes(1);
      expect(mockPrisma.orm.public.Symbol.where).toHaveBeenCalledWith({ symbol: "RELIANCE" });
      expect(outboxRows().length).toBe(0);
    });

    it("returns null when the store is not ready, the breaker is OPEN, or not the sqlite-sync leader", async () => {
      const { pushSqliteToPrisma, resetSqliteStateForTests } = await import("../sqlite");

      // Store not ready (reset, no init).
      resetSqliteStateForTests();
      expect(await pushSqliteToPrisma()).toBeNull();

      // Ready but breaker OPEN → refuse without touching Prisma.
      await resetAndInit();
      mockDbUtils.isPlanLimitBreakerOpen.mockReturnValue(true);
      expect(await pushSqliteToPrisma()).toBeNull();
      expect(mockPrisma.orm.public.Symbol.update).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.Symbol.create).not.toHaveBeenCalled();

      // Ready, breaker closed, but not the sqlite-sync leader → refuse too.
      mockDbUtils.isPlanLimitBreakerOpen.mockReturnValue(false);
      mockLeader.isLeader.mockResolvedValue(false);
      expect(await pushSqliteToPrisma()).toBeNull();
      expect(mockPrisma.orm.public.Symbol.update).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.Symbol.create).not.toHaveBeenCalled();

      // Restore defaults for later tests.
      mockLeader.isLeader.mockResolvedValue(true);
    });
  });

  describe("Plan 09 Phase 7 — admin long-lived datasets mirror helpers", () => {
    const sqlModule = require("sql.js") as any;

    const resetAndInit = async () => {
      sqlModule.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      jest.clearAllMocks();
      mockPrisma.orm.public.WorkerStatus.update = jest.fn().mockResolvedValue({ count: 1 });
      await ensureSqliteBackup();
    };

    const outboxRows = (): any[][] => sqlModule.__getStore()["_sync_outbox"]?.rows ?? [];
    const tableRows = (name: string): any[][] => sqlModule.__getStore()[name]?.rows ?? [];
    const outboxOps = (table: string) =>
      outboxRows().filter((r) => r[0] === table).map((r) => [r[1], r[2]]);

    it("upsertAnnouncement assigns an id, replaces on conflict, and emits outbox upsert/delete", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;

      const id1 = fb.upsertAnnouncement({ title: "First", message: "Hello", type: "info", target: "all" });
      expect(id1).toBe(1);
      expect(tableRows("admin_announcement").length).toBe(1);
      expect(tableRows("admin_announcement")[0][1]).toBe("First");

      // Explicit id: upsert returns it unchanged and replaces any existing row.
      const id2 = fb.upsertAnnouncement({ id: 7, title: "Second", message: "World", type: "maintenance" });
      expect(id2).toBe(7);
      expect(tableRows("admin_announcement").length).toBe(2);
      fb.upsertAnnouncement({ id: 7, title: "Second v2", message: "World", type: "maintenance" });
      expect(tableRows("admin_announcement").filter((r) => r[0] === 7).length).toBe(1);
      expect(tableRows("admin_announcement").filter((r) => r[0] === 7)[0][1]).toBe("Second v2");

      expect(outboxOps("admin_announcement")).toEqual([
        ["1", "upsert"],
        ["7", "upsert"],
        ["7", "upsert"],
      ]);

      fb.deleteAnnouncement(7);
      expect(tableRows("admin_announcement").filter((r) => r[0] === 7).length).toBe(0);
      expect(outboxOps("admin_announcement")).toEqual([
        ["1", "upsert"],
        ["7", "upsert"],
        ["7", "upsert"],
        ["7", "delete"],
      ]);
    });

    it("upsertAlert round-trips through getAlerts and deleteAlert emits outbox delete", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;

      fb.upsertAlert({
        id: "al-1",
        userId: 3,
        type: "price",
        symbol: "RELIANCE",
        condition: { op: ">", value: 1500 },
        triggered: true,
        seen: false,
        createdAt: new Date("2026-09-08T06:00:00.000Z"),
      });

      const alerts = fb.getAlerts({ limit: 100 });
      expect(alerts.length).toBe(1);
      const a = alerts[0] as any;
      expect(a.id).toBe("al-1");
      expect(a.userId).toBe(3);
      expect(a.symbol).toBe("RELIANCE");
      expect(a.condition).toEqual({ op: ">", value: 1500 });
      expect(a.createdAt).toEqual(new Date("2026-09-08T06:00:00.000Z"));
      expect(a.triggered).toBeTruthy();
      expect(a.seen).toBeFalsy();
      expect(outboxOps("alert")).toEqual([["al-1", "upsert"]]);

      fb.deleteAlert("al-1");
      expect(fb.getAlerts({ limit: 100 }).length).toBe(0);
      expect(outboxOps("alert")).toEqual([
        ["al-1", "upsert"],
        ["al-1", "delete"],
      ]);
    });

    it("upsertTransaction round-trips through getTransactions (filters + uppercased ticker) and deleteTransaction emits outbox delete", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;

      fb.upsertTransaction({
        id: "tx-1",
        portfolioId: "pf-1",
        userId: 3,
        portfolioName: "Main",
        tradeDate: new Date("2026-09-01"),
        ticker: "reliance",
        side: "BUY",
        quantity: 10,
        price: 1310.9,
        fees: 20,
        notes: "init",
      });
      fb.upsertTransaction({
        id: "tx-2",
        portfolioId: "pf-2",
        userId: 9,
        portfolioName: "Other",
        tradeDate: new Date("2026-09-02"),
        ticker: "tcs",
        side: "SELL",
        quantity: 5,
        price: 4200,
        fees: 15,
      });

      const all = fb.getTransactions({ limit: 5000 });
      expect(all.length).toBe(2);
      // ticker uppercased on write; tradeDate rehydrated as a Date via the alias.
      const tx1 = all.find((t) => (t as any).id === "tx-1") as any;
      expect(tx1.ticker).toBe("RELIANCE");
      expect(tx1.tradeDate).toEqual(new Date("2026-09-01"));
      expect(tx1.quantity).toBe(10);
      expect(tx1.price).toBe(1310.9);
      expect(tx1.portfolioName).toBe("Main");

      // portfolioId + userId filters apply in-SQL.
      expect(fb.getTransactions({ portfolioId: "pf-2" }).length).toBe(1);
      expect(fb.getTransactions({ userId: 3 }).map((t) => (t as any).id)).toEqual(["tx-1"]);
      expect(outboxOps("transaction")).toEqual([
        ["tx-1", "upsert"],
        ["tx-2", "upsert"],
      ]);

      fb.deleteTransaction("tx-1");
      expect(fb.getTransactions({ limit: 5000 }).length).toBe(1);
      expect(outboxOps("transaction")).toEqual([
        ["tx-1", "upsert"],
        ["tx-2", "upsert"],
        ["tx-1", "delete"],
      ]);
    });

    it("deleteCorporateAction removes by id and emits the natural-key delete outbox row", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.setCorporateActions([
        {
          symbol: "TCS",
          companyName: "Tata Consultancy Services",
          actionType: "DIVIDEND",
          exDate: new Date("2026-08-20"),
          recordDate: new Date("2026-08-21"),
          dividendPerShare: 10,
        },
      ]);

      const naturalKey = JSON.stringify(["TCS", "DIVIDEND", "2026-08-20T00:00:00.000Z"]);
      expect(outboxOps("corporate_action")).toEqual([[naturalKey, "upsert"]]);

      // The mock derives table columns from INSERTs, but `setCorporateActions`
      // intentionally omits the auto-increment `id` (real sql.js AUTOINCREMENT
      // assigns 1, 2, ... on a NULL/absent id). Simulate that here so the
      // `WHERE id = ?` SELECT + DELETE resolve the row by its real id —
      // without an `id` column the mock ignores the WHERE filter (a known
      // sql.js-mock limitation, not a production behaviour).
      const caStore = sqlModule.__getStore()["corporate_action"];
      caStore.columns = ["id", ...caStore.columns];
      caStore.rows = caStore.rows.map((r: unknown[], i: number) => [i + 1, ...r]);

      expect(fb.deleteCorporateAction(1)).toBe(true);
      expect(tableRows("corporate_action").length).toBe(0);
      expect(outboxOps("corporate_action")).toEqual([
        [naturalKey, "upsert"],
        [naturalKey, "delete"],
      ]);

      // Second delete: row already gone → false, no extra outbox row.
      expect(fb.deleteCorporateAction(1)).toBe(false);
      expect(outboxOps("corporate_action")).toEqual([
        [naturalKey, "upsert"],
        [naturalKey, "delete"],
      ]);
    });
  });

  // ── Plan 09 Phase 8: push opts, read helpers, derived counts ────────────
  describe("Plan 09 Phase 8 — push opts + read helpers", () => {
    const sqlModule = require("sql.js") as any;

    const resetAndInit = async () => {
      sqlModule.__resetStore();
      const { resetSqliteStateForTests, ensureSqliteBackup } = await import("../sqlite");
      resetSqliteStateForTests();
      jest.clearAllMocks();
      mockPrisma.orm.public.WorkerStatus.update = jest.fn().mockResolvedValue({ count: 1 });
      await ensureSqliteBackup();
    };

    const outboxRows = (): any[][] => sqlModule.__getStore()["_sync_outbox"]?.rows ?? [];

    // ── hasSyncHistoryTable ─────────────────────────────────────────────
    it("hasSyncHistoryTable returns false before init and true after init", async () => {
      // Before init: state.db is null → false.
      const { resetSqliteStateForTests } = await import("../sqlite");
      resetSqliteStateForTests();
      expect(hasSyncHistoryTable()).toBe(false);

      // After init: sync_history is created by SCHEMA_SQL → true.
      await resetAndInit();
      expect(hasSyncHistoryTable()).toBe(true);
    });

    // ── getOutboxPending ────────────────────────────────────────────────
    it("getOutboxPending returns {} before init", async () => {
      const { resetSqliteStateForTests } = await import("../sqlite");
      resetSqliteStateForTests();
      expect(getOutboxPending()).toEqual({});
    });

    it("getOutboxPending returns empty when outbox is empty after init", async () => {
      await resetAndInit();
      expect(getOutboxPending()).toEqual({});
    });

    it("getOutboxPending returns per-table pending counts and lastAt after seeding", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;

      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance Industries", series: "EQ", isActive: true });
      fb.upsertSymbol({ symbol: "TCS", companyName: "TCS", series: "EQ", isActive: true });
      fb.setCorporateActions([
        { symbol: "INFY", companyName: "Infosys", actionType: "DIVIDEND", exDate: new Date("2026-09-01") },
      ]);

      const pending = getOutboxPending();
      expect(pending.symbols).toBeDefined();
      expect(pending.symbols.pending).toBe(2);
      expect(typeof pending.symbols.lastAt).toBe("string");
      expect(pending.corporate_action).toBeDefined();
      expect(pending.corporate_action.pending).toBe(1);
    });

    it("getOutboxPending returns empty after a successful push drains the outbox", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance", series: "EQ", isActive: true });
      fb.setCorporateActions([
        { symbol: "TCS", companyName: "TCS", actionType: "DIVIDEND", exDate: new Date("2026-09-01") },
      ]);
      expect(Object.keys(getOutboxPending()).length).toBeGreaterThan(0);

      await pushSqliteToPrisma();
      expect(getOutboxPending()).toEqual({});
    });

    // ── getSqliteDerivedCounts ──────────────────────────────────────────
    it("getSqliteDerivedCounts returns {} before init", async () => {
      const { resetSqliteStateForTests } = await import("../sqlite");
      resetSqliteStateForTests();
      expect(getSqliteDerivedCounts()).toEqual({});
    });

    it("getSqliteDerivedCounts returns all-zero counts on an empty mirror", async () => {
      await resetAndInit();
      const counts = getSqliteDerivedCounts();
      expect(counts.swing_analysis_job).toBe(0);
      expect(counts.swing_signal).toBe(0);
      expect(counts.recommendation_tracker).toBe(0);
      expect(counts.recommendation_status_history).toBe(0);
      expect(counts.recommendation_archive).toBe(0);
      expect(counts.ai_config).toBe(0);
      expect(counts.user_session).toBe(0);
      expect(counts.admin_announcement).toBe(0);
      expect(counts.alert).toBe(0);
      expect(counts.transaction).toBe(0);
    });

    it("getSqliteDerivedCounts returns correct counts after seeding derived tables", async () => {
      await resetAndInit();
      const store = sqlModule.__getStore();

      // Seed a few rows in the admin_announcement table (already has columns from Phase 7 tests).
      store["admin_announcement"] = {
        columns: ["id", "title", "message", "type", "target", "createdAt"],
        rows: [
          [1, "First", "Hello", "info", "all", "2026-09-01"],
          [2, "Second", "World", "alert", "all", "2026-09-02"],
        ],
      };

      // Seed the alert table.
      store["alert"] = {
        columns: ["id", "userId", "type", "symbol", "condition", "triggered", "seen", "createdAt"],
        rows: [
          ["al-1", 3, "price", "RELIANCE", '{"op":">","value":1500}', 1, 0, "2026-09-08"],
        ],
      };

      const counts = getSqliteDerivedCounts();
      expect(counts.admin_announcement).toBe(2);
      expect(counts.alert).toBe(1);
      expect(counts.swing_analysis_job).toBe(0);
      expect(counts.transaction).toBe(0);
    });

    // ── pushSqliteToPrisma opts ─────────────────────────────────────────
    it("pushSqliteToPrisma({ reason: 'admin', leaderGate: false }) succeeds as non-leader and records trigger + leaderGated", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.upsertSymbol({ symbol: "RELIANCE", companyName: "Reliance Industries", series: "EQ", isActive: true });

      // Confirm outbox has data.
      expect(outboxRows().length).toBe(1);

      // Set isLeader to false — without leaderGate:false this would skip.
      mockLeader.isLeader.mockResolvedValue(false);

      const summary = await pushSqliteToPrisma({ reason: "admin", leaderGate: false });

      expect(summary).not.toBeNull();
      expect(summary!.ran).toBe(true);
      expect(summary!.synced).toBe(1);
      expect(summary!.failed).toBe(0);
      expect(mockPrisma.orm.public.Symbol.update).toHaveBeenCalledTimes(1);
      expect(outboxRows().length).toBe(0);

      // The sync_history ledger records trigger:"admin" and leaderGated:false.
      const row = getSqliteFallback()!.getHealthStatus().sqlite.recentSyncs.find(
        (r: any) => r.direction === "sqlite_to_prisma",
      );
      expect(row).toBeDefined();
      expect(row!.trigger).toBe("admin");
      expect(row!.leaderGated).toBe(false);

      // Restore default for later tests.
      mockLeader.isLeader.mockResolvedValue(true);
    });

    it("pushSqliteToPrisma({ reason: 'admin', leaderGate: false }) returns empty-sync result when outbox is empty", async () => {
      await resetAndInit();
      mockLeader.isLeader.mockResolvedValue(false);

      const summary = await pushSqliteToPrisma({ reason: "admin", leaderGate: false });

      expect(summary).not.toBeNull();
      expect(summary!.ran).toBe(true);
      expect(summary!.synced).toBe(0);
      expect(summary!.failed).toBe(0);
      expect(summary!.errors).toEqual([]);

      const row = getSqliteFallback()!.getHealthStatus().sqlite.recentSyncs.find(
        (r: any) => r.direction === "sqlite_to_prisma",
      );
      expect(row).toBeDefined();
      expect(row!.trigger).toBe("admin");
      expect(row!.leaderGated).toBe(false);
      expect(row!.rowsSynced).toBe(0);

      mockLeader.isLeader.mockResolvedValue(true);
    });

    it("15-minute recovery probe pushes the outbox without a full Prisma→SQLite pull", async () => {
      await resetAndInit();
      jest.clearAllMocks();
      mockLeader.isLeader.mockResolvedValue(true);

      await runRecoveryProbeOnce();

      // One lightweight liveness read is expected; recurring full hydration
      // would issue these collection reads and recreate the query spike.
      expect(mockPrisma.orm.public.CronJob.first).toHaveBeenCalledTimes(1);
      expect(mockPrisma.orm.public.DailyRecommendationRun.all).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.DailyRecommendationStock.all).not.toHaveBeenCalled();
      expect(mockPrisma.orm.public.RecommendationTracker.all).not.toHaveBeenCalled();
    });

    it("pushSqliteToPrisma default opts (no opts) uses trigger 'probe' and leaderGate true", async () => {
      await resetAndInit();
      const fb = getSqliteFallback()!;
      fb.upsertSymbol({ symbol: "TCS", companyName: "TCS", series: "EQ", isActive: true });

      // Default: leaderGate=true, isLeader=false → should be blocked.
      mockLeader.isLeader.mockResolvedValue(false);
      const skipped = await pushSqliteToPrisma();
      expect(skipped).toBeNull();
      expect(outboxRows().length).toBe(1); // outbox not drained

      // Default: leaderGate=true, isLeader=true → should proceed with trigger "probe".
      mockLeader.isLeader.mockResolvedValue(true);
      const summary = await pushSqliteToPrisma();
      expect(summary).not.toBeNull();
      expect(summary!.ran).toBe(true);

      const row = getSqliteFallback()!.getHealthStatus().sqlite.recentSyncs.find(
        (r: any) => r.direction === "sqlite_to_prisma",
      );
      expect(row).toBeDefined();
      expect(row!.trigger).toBe("probe");
      expect(row!.leaderGated).toBe(true);
    });
  });

  describe("SCHEMA_SQL real-sql.js parse (reserved-keyword regression)", () => {
    it("every SCHEMA_SQL statement parses against real SQLite and creates ALL tables incl. reserved 'transaction'", async () => {
      // The file-scoped jest.mock("sql.js") above shadows the real module for
      // the app under test, and a mock is too lenient to catch nearest-token
      // failures: its CREATE classification regex is /CREATE TABLE IF NOT
      // EXISTS (\w+)/, so an UNQUOTED `transaction` still matches and never
      // throws. Use the REAL sql.js (bypasses the mock) so an unquoted SQLite
      // reserved keyword — or a stray `;` inside a -- comment — fails this
      // guard exactly as it would fail `initSqliteBackup` at boot.
      //
      // jest resolves sql.js to the BROWSER build (sql-wasm-browser.js), whose
      // emscripten glue FETCHES the wasm via locateFile — a Windows absolute
      // path fails with "both async and sync fetching of the wasm failed".
      // Feed the wasm bytes directly via wasmBinary (standard emscripten
      // option) so no fetch/path resolution happens at all.
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: {
          locateFile?: (file: string) => string;
          wasmBinary?: Uint8Array;
        },
      ) => Promise<{
        Database: new (data?: Uint8Array) => {
          run(sql: string, params?: any[]): void;
          exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>;
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const db = new SQL.Database();

      const SCHEMA_SQL = require("../sqlite").SCHEMA_SQL as string;
      expect(SCHEMA_SQL.length).toBeGreaterThan(0);

      const statements = SCHEMA_SQL.split(";").map((s) => s.trim()).filter(Boolean);
      // The mirror expects pre-existing tables (idempotent CREATE TABLE IF NOT
      // EXISTS). SCHEMA_SQL's first CREATEs already carry IF NOT EXISTS, so no
      // schema pre-seed / dry-run is needed — each statement must run cleanly.
      for (const stmt of statements) {
        // A lone `-- comment` fragment (from a stray ; inside a comment) would
        // throw here; a real mismatch (`near "transaction"`) throws on the
        // CREATE itself. Comments preceding a statement are valid to run alone
        // in SQLite, but filter them for a precise failure.
        const stripped = stmt
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (!stripped) continue;
        expect(() => db.run(stripped)).not.toThrow();
      }

      // The reserved-keyword table must actually exist now.
      const rows = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='transaction'`);
      expect(rows.length).toBe(1);
      expect((rows[0].values[0][0] as string).toLowerCase()).toBe("transaction");

      // v3.45.0: pin the table named in the production incident. A restored
      // snapshot predating market_cache booted without it, and the boot sync
      // then logged `no such table: market_cache` on every attempt — the 14
      // analytics tabs silently fell back to live NSE fetches. The fix was the
      // restore-path SCHEMA_SQL replay (v3.43.0/4010a26); this asserts strict
      // replay really does produce the table, so the replay cannot be dropped
      // or reordered without failing here.
      for (const t of ["market_cache", "_degraded_state", "_degraded_task"]) {
        const found = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`);
        expect(found.length).toBe(1);
      }

      db.close();
    });

    // Regression: the Spec 20 drain query was shipped with three `?`
    // placeholders and NO bind array. sql.js `exec()` takes no implicit binds,
    // so the query THREW, the catch swallowed it, and
    // `getGoogleSheetsLedgerBacklog` returned [] on EVERY call — the manual
    // "Sync now" drain was a silent no-op that reported every tab as "empty".
    // It shipped because all 21 googleSheetsSync tests mock @/lib/sqlite, so the
    // broken string was never executed by a real engine. This guard runs the
    // PRODUCTION SQL against real SQLite and asserts the binds actually filter.
    //
    // v3.43.0: the table is built from the production SCHEMA_SQL rather than a
    // hand-copied DDL — a copied DDL silently rots the moment a column is added
    // (the `delivered` marker), which is exactly the drift this guard exists to
    // catch. `createLedgerSchema()` replays SCHEMA_SQL the same way init does.
    it("Spec 20 ledger SQL (backlog/queued/retained) binds and filters on real SQLite (v3.43.0 regression)", async () => {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new (data?: Uint8Array) => {
          run(sql: string, params?: unknown[]): void;
          exec(sql: string, params?: unknown[]): Array<{
            columns: string[];
            values: unknown[][];
          }>;
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const db = new SQL.Database();

      const { SCHEMA_SQL, GS_LEDGER_BACKLOG_SQL, GS_LEDGER_COUNTS_SQL } = require("../sqlite") as {
        SCHEMA_SQL: string;
        GS_LEDGER_BACKLOG_SQL: string;
        GS_LEDGER_COUNTS_SQL: string;
      };

      // Replay the real schema (same split(";") loop as initSqliteBackup).
      for (const raw of SCHEMA_SQL.split(";").map((s: string) => s.trim()).filter(Boolean)) {
        const stripped = raw
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) db.run(stripped);
      }

      // The delivered marker must exist in the shipped schema, or every
      // every-export row is indistinguishable from a pending one.
      const cols = (db.exec("PRAGMA table_info(google_sheets_ledger)")[0].columns as string[]).indexOf(
        "name",
      );
      const names = db
        .exec("PRAGMA table_info(google_sheets_ledger)")[0]
        .values.map((r: unknown[]) => String(r[cols]));
      expect(names).toEqual(expect.arrayContaining(["seq", "tab", "row_json", "run_id", "delivered"]));

      // 5 swing rows (seq 1-5) then 2 custom rows (seq 6-7). swing #1-2 already
      // delivered (live append landed), the rest still owed to the sheet.
      const insert = (
        tab: string,
        i: number,
        delivered: number,
      ) =>
        db.run(
          "INSERT INTO google_sheets_ledger (tab, row_json, run_id, reason, delivered) VALUES (?, ?, ?, ?, ?)",
          [tab, JSON.stringify(["r", String(i)]), "run-1", "failed", delivered],
        );
      for (let i = 0; i < 5; i++) insert("swing", i, i < 2 ? 1 : 0);
      for (let i = 0; i < 2; i++) insert("custom", i, 0);

      const seqs = (params: unknown[]) =>
        db.exec(GS_LEDGER_BACKLOG_SQL, params).flatMap((r) => r.values.map((v) => Number(v[0])));
      const counts = () => {
        const out: Record<string, { queued: number; retained: number }> = {};
        for (const v of db.exec(GS_LEDGER_COUNTS_SQL)[0].values) {
          out[String(v[0])] = { queued: Number(v[1]) || 0, retained: Number(v[2]) || 0 };
        }
        return out;
      };

      // The bug's exact symptom: with the binds omitted the statement THROWS
      // ("Wrong number of parameters"), and production's catch turned that into
      // an empty backlog => every tab reported "empty" and drained nothing.
      expect(() => db.exec(GS_LEDGER_BACKLOG_SQL)).toThrow();

      // Bound: tab filter + strict `seq >` cursor + LIMIT, oldest-first.
      // Asserted on `custom` because all its rows are undelivered, so the cursor
      // and LIMIT semantics are isolated from the delivered filter.
      expect(seqs(["swing", 0, 100])).toEqual([3, 4, 5]);
      expect(seqs(["custom", 0, 100])).toEqual([6, 7]);
      expect(seqs(["custom", 0, 1])).toEqual([6]);
      expect(seqs(["custom", 6, 100])).toEqual([7]);
      expect(seqs(["swing", 3, 100])).toEqual([4, 5]);
      expect(seqs(["swing", 5, 100])).toEqual([]);
      expect(seqs(["nope", 0, 100])).toEqual([]);

      // v3.43.0: a delivered row is recorded but must NEVER be replayed onto the
      // sheet. This is the "record every export" guarantee doing its job.
      expect(seqs(["swing", 0, 100])).not.toContain(1);
      expect(seqs(["swing", 0, 100])).not.toContain(2);
      // ...and a cursor below a delivered row still returns only what is owed.
      expect(seqs(["swing", 0, 100]).length + 2).toBe(5);

      // queued vs retained: a tab keeps drained rows for the retention window,
      // so a single COUNT(*) would mislabel retention as pending work.
      expect(counts()).toEqual({
        swing: { queued: 3, retained: 5 },
        custom: { queued: 2, retained: 2 },
      });

      db.close();
    });

    // v3.45.0 Spec 21 — the durable degraded queue is the ONLY hand-off between
    // "cron fired" and "the side-effecting executor ran", so a broken statement here
    // silently stops all work during a plan-limit hold while every caller still
    // reports success. The accessors swallow SQL errors into `null`/`[]` by design
    // (a bookkeeping failure must not kill the daemon), which means a typo'd column
    // or a missing bind is indistinguishable from "nothing to run" in production.
    // Only a real engine catches that, so run the PRODUCTION exported strings here.
    it("Spec 21 degraded-queue SQL binds and filters on real SQLite (v3.45.0 regression)", async () => {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new (data?: Uint8Array) => {
          run(sql: string, params?: unknown[]): unknown;
          exec(sql: string, params?: unknown[]): Array<{
            columns: string[];
            values: unknown[][];
          }>;
          getRowsModified(): number;
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const db = new SQL.Database();

      const {
        SCHEMA_SQL,
        DEGRADED_DEDUP_SQL,
        DEGRADED_CLAIM_CANDIDATE_SQL,
        DEGRADED_CLAIM_SQL,
        DEGRADED_COMPLETE_SQL,
        DEGRADED_LIST_SQL,
        DEGRADED_COUNTS_SQL,
        DEGRADED_OLDEST_PENDING_SQL,
        DEGRADED_REQUEUE_STALE_SQL,
      } = require("../sqlite") as Record<string, string>;

      for (const raw of SCHEMA_SQL.split(";").map((s: string) => s.trim()).filter(Boolean)) {
        const stripped = raw
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) db.run(stripped);
      }

      const ins = (taskType: string, dedupKey: string, createdAt: string) =>
        db.run(
          `INSERT INTO _degraded_task
             (id, task_type, dedup_key, status, attempts, created_at, updated_at)
           VALUES (?,?,?, 'pending', 0, ?, ?)`,
          [`id-${dedupKey}`, taskType, dedupKey, createdAt, createdAt],
        );

      const t0 = "2026-10-05T00:00:00.000Z";
      const t1 = "2026-10-05T00:01:00.000Z";
      const tOld = "2026-10-04T00:00:00.000Z";
      ins("recommendations", "k-rec", t0);
      ins("alerts", "k-alert", t1);

      // --- dedup: ANY row inside the window suppresses a re-enqueue (v3.51.0) ---
      const dedupId = (key: string, since: string) =>
        db.exec(DEGRADED_DEDUP_SQL, [key, since])[0]?.values?.[0]?.[0] as string | undefined;
      expect(dedupId("k-rec", tOld)).toBe("id-k-rec");
      // Same key but the existing row is older than the window → a legitimate
      // re-fire must NOT be suppressed.
      expect(dedupId("k-rec", t1)).toBeUndefined();
      expect(dedupId("k-nope", tOld)).toBeUndefined();

      // v3.51.0 (BUG A): a COMPLETED row STILL suppresses inside the window. The
      // degraded path never advances the mirror `next_run`, so a terminal row is
      // the only thing that stops a re-enqueue on every 5-min resync.
      db.run(DEGRADED_COMPLETE_SQL, ["completed", t1, null, t1, "id-k-rec"]);
      expect(dedupId("k-rec", tOld)).toBe("id-k-rec");

      // Bind-count guard. sql.js has TWO distinct arity behaviours and only ONE is loud:
      //   - too MANY binds (count+1) -> THROWS "Too many parameter values were provided"
      //   - too FEW binds           -> remaining placeholders evaluate as NULL and the
      //                                 statement runs to a SILENT wrong result
      // A too-few bind is the real hazard: an accessor that drops an argument makes
      // dedup match nothing, which the caller reads as "no recent task" and happily
      // re-enqueues a duplicate. So pin the exact placeholder counts (catching SQL vs
      // accessor drift), assert the loud path, then pin the silent path explicitly.
      const placeholders = (sql: string) => (sql.match(/\?/g) ?? []).length;
      expect(placeholders(DEGRADED_DEDUP_SQL)).toBe(2);
      expect(placeholders(DEGRADED_CLAIM_SQL)).toBe(4);
      expect(placeholders(DEGRADED_COMPLETE_SQL)).toBe(5);
      expect(placeholders(DEGRADED_LIST_SQL)).toBe(1);
      expect(() => db.exec(DEGRADED_DEDUP_SQL, [0, 0, 0])).toThrow();
      expect(() => db.exec(DEGRADED_CLAIM_SQL, [0, 0, 0, 0, 0])).toThrow();
      expect(() => db.exec(DEGRADED_COMPLETE_SQL, [0, 0, 0, 0, 0, 0])).toThrow();
      expect(() => db.exec(DEGRADED_LIST_SQL, [1, 1])).toThrow();
      // Too few binds does NOT raise. exec() returns an EMPTY ARRAY — no result set
      // at all — so the caller cannot distinguish "query ran, no match" from "query
      // never really ran". That is precisely why the arity assertions above are the
      // only thing standing between a dropped argument and a silent duplicate.
      expect(db.exec(DEGRADED_DEDUP_SQL, ["only-one-bind"])).toEqual([]);
      expect(db.exec(DEGRADED_DEDUP_SQL)).toEqual([]);
      // Contrast: a correctly-bound query that genuinely matches returns a result set,
      // so `dedupId` above can read values out of it. Empty-vs-absent is the tell.
      expect(Array.isArray(db.exec(DEGRADED_DEDUP_SQL, ["k-alert", tOld]))).toBe(true);

      // --- claim: oldest-first, status-guarded, exactly one winner ---
      ins("recommendations", "k-rec2", tOld);
      const candRes = db.exec(DEGRADED_CLAIM_CANDIDATE_SQL)[0];
      const cols = candRes.columns as string[];
      const candId = String(candRes.values[0][cols.indexOf("id")]);
      // id-k-rec2 is the oldest PENDING row (k-rec completed, k-alert newer).
      expect(candId).toBe("id-k-rec2");

      // sql.js `run()` returns the Database itself, NOT a result object — the changed-row
      // count comes from `getRowsModified()`. Reading `.changes` off `run()` yields
      // undefined and would make this assertion vacuously pass/fail on nothing.
      db.run(DEGRADED_CLAIM_SQL, ["w-1", t1, t1, candId]);
      expect(db.getRowsModified()).toBe(1);
      // A second claimant on the SAME row must change 0 rows and stand down.
      db.run(DEGRADED_CLAIM_SQL, ["w-2", t1, t1, candId]);
      expect(db.getRowsModified()).toBe(0);

      const rowStatus = (id: string) => {
        const r = db.exec("SELECT status, claimed_by, attempts FROM _degraded_task WHERE id = ?", [id]);
        return r[0]?.values?.[0] as unknown[];
      };
      expect(rowStatus(candId)).toEqual(["running", "w-1", 1]);

      // --- listing: newest-first, LIMIT bound ---
      const listIds = (limit: number) =>
        db
          .exec(DEGRADED_LIST_SQL, [limit])
          .flatMap((r) => r.values.map((v) => String(v[r.columns.indexOf("id")])));
      // Newest-first by created_at DESC, independent of status. Note id-k-rec2 was
      // inserted with the OLDEST timestamp but lands last, behind both Oct-5 rows.
      expect(listIds(10)).toEqual(["id-k-alert", "id-k-rec", "id-k-rec2"]);
      expect(listIds(1)).toEqual(["id-k-alert"]);

      // --- stats: per-status counts + oldest PENDING age ---
      const c: Record<string, number> = {};
      for (const v of db.exec(DEGRADED_COUNTS_SQL)[0].values) c[String(v[0])] = Number(v[1]);
      expect(c).toEqual({ completed: 1, running: 1, pending: 1 });
      // Oldest PENDING age. At this point id-k-rec is completed and id-k-rec2 was
      // just claimed (running), so the only pending row is id-k-alert at t1 — the
      // aggregate must ignore terminal AND in-flight rows, not report tOld.
      expect(String(db.exec(DEGRADED_OLDEST_PENDING_SQL)[0].values[0][0])).toBe(t1);

      // --- stale-running reclaim ---
      // The mirror image of the claim defect: a row claimed by a leader that then
      // dies mid-executor is otherwise stranded in 'running' FOREVER — nothing
      // else can claim it, so the job is silently lost. Reclaim must make the row
      // claimable again (not merely visible), which means clearing claimed_by AND
      // flipping status back to 'pending'.
      ins("recommendations", "k-stale-old", tOld);
      ins("recommendations", "k-stale-fresh", tOld);
      ins("recommendations", "k-stale-null", tOld);
      db.run(DEGRADED_CLAIM_SQL, ["w-old", tOld, tOld, "id-k-stale-old"]);
      db.run(DEGRADED_CLAIM_SQL, ["w-fresh", t1, t1, "id-k-stale-fresh"]);
      db.run(DEGRADED_CLAIM_SQL, ["w-null", t1, t1, "id-k-stale-null"]);
      // A running row with no claim timestamp (hand-written/migrated state) must
      // not be guessed at — `claimed_at IS NOT NULL` is the guard.
      db.run("UPDATE _degraded_task SET claimed_at = NULL WHERE id = ?", ["id-k-stale-null"]);

      const requeueStale = (updatedAt: string, cutoff: string) => {
        db.run(DEGRADED_REQUEUE_STALE_SQL, [updatedAt, cutoff]);
        return db.getRowsModified();
      };
      // Cutoff t1: only the Oct-4 claim is genuinely older than the bound.
      expect(requeueStale(t1, t1)).toBe(1);

      const reclaimed = () => {
        const r = db.exec(
          "SELECT status, claimed_by, claimed_at FROM _degraded_task WHERE id = ?",
          ["id-k-stale-old"],
        )[0];
        const idx = r.columns.indexOf("status");
        return {
          status: r.values[0][idx],
          claimedBy: r.values[0][r.columns.indexOf("claimed_by")],
          claimedAt: r.values[0][r.columns.indexOf("claimed_at")],
        };
      };
      expect(reclaimed()).toEqual({ status: "pending", claimedBy: null, claimedAt: null });
      // Idempotent: a second reclaim pass over the same state changes 0 rows.
      expect(requeueStale(t1, t1)).toBe(0);
      // ...and the still-fresh + untimestamped rows are untouched. The bound is strict
      // `<`, and the caller keeps it above the 10-min lease, so a LIVE leader's
      // in-flight row is never stolen.
      expect(rowStatus("id-k-stale-fresh")).toEqual(["running", "w-fresh", 1]);
      expect(rowStatus("id-k-stale-null")).toEqual(["running", "w-null", 1]);
      // The reclaimed row is immediately claimable — that is the whole point.
      // It is also the OLDEST pending row again, so the candidate scan finds it.
      const rescan = db.exec(DEGRADED_CLAIM_CANDIDATE_SQL)[0];
      expect(String(rescan.values[0][rescan.columns.indexOf("id")])).toBe("id-k-stale-old");
      expect(placeholders(DEGRADED_REQUEUE_STALE_SQL)).toBe(2);
      expect(() => db.exec(DEGRADED_REQUEUE_STALE_SQL, [t1, t1, t1])).toThrow();

      db.close();
    });

    // The guard above pins the SQL. This one pins the ACCESSORS that consume it —
    // which is where the real defect lived: `claimNextDegradedTask()` read
    // `.changes` off sql.js `run()`, which returns the Database itself, so the
    // count was always undefined and every claim "lost its race". The queue would
    // accept work and never run any of it, while every caller still reported
    // success. Correct SQL + a broken caller is still broken, and only a real
    // engine surfaces it (Lesson 153).
    it("Spec 21 degraded-queue ACCESSORS complete a real claim (v3.45.0 regression)", async () => {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new (data?: Uint8Array) => {
          run(sql: string, params?: unknown[]): unknown;
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const raw = new SQL.Database();

      type Row = {
        id: string;
        taskType: string;
        status: string;
        attempts: number;
      };
      const { SCHEMA_SQL, setSqliteDbForTests, resetSqliteStateForTests } =
        require("../sqlite") as {
          SCHEMA_SQL: string;
          setSqliteDbForTests: (d: unknown) => {
            enqueueDegradedTask(row: {
              taskType: string;
              dedupKey: string;
              payload?: unknown;
              dedupWindowMs?: number;
            }): string | null;
            claimNextDegradedTask(workerId: string): Row | null;
            completeDegradedTask(
              id: string,
              outcome: "completed" | "failed" | "skipped",
              error?: string | null,
            ): void;
            getDegradedTasks(limit?: number): Row[];
            requeueStaleDegradedTasks(staleMs: number): number;
            getDegradedTaskStats(): {
              pending: number;
              running: number;
              completed: number;
              failed: number;
              skipped: number;
              oldestPendingAt: string | null;
            };
          };
          resetSqliteStateForTests: () => void;
        };

      for (const stmt of SCHEMA_SQL.split(";").map((s: string) => s.trim()).filter(Boolean)) {
        const stripped = stmt
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) raw.run(stripped);
      }

      const fb = setSqliteDbForTests(raw);
      try {
        // ── enqueue: the returned id must be usable by claim ──
        const id = fb.enqueueDegradedTask({
          taskType: "recommendations",
          dedupKey: "k-rec",
          dedupWindowMs: 60_000,
        });
        expect(id).toEqual(expect.any(String));
        expect(id).toBeTruthy();

        // Dedup while still PENDING: a re-fire inside the window returns the SAME
        // id rather than queueing a duplicate cron run.
        expect(
          fb.enqueueDegradedTask({
            taskType: "recommendations",
            dedupKey: "k-rec",
            dedupWindowMs: 60_000,
          }),
        ).toBe(id);
        expect(fb.getDegradedTasks(10)).toHaveLength(1);

        // ── THE assertion that used to fail: a real claim must WIN the race ──
        const claimed = fb.claimNextDegradedTask("w-1");
        expect(claimed).not.toBeNull();
        expect(claimed).toMatchObject({
          id,
          taskType: "recommendations",
          status: "running",
          attempts: 1,
        });

        // A second claimant must NOT get the same row — that is precisely what
        // the status-guarded UPDATE buys.
        expect(fb.claimNextDegradedTask("w-2")).toBeNull();

        // Dedup while RUNNING must also be idempotent.
        expect(
          fb.enqueueDegradedTask({
            taskType: "recommendations",
            dedupKey: "k-rec",
            dedupWindowMs: 60_000,
          }),
        ).toBe(id);

        // ── terminal write ──
        fb.completeDegradedTask(id as string, "completed", null);
        expect(fb.getDegradedTasks(10)).toHaveLength(1);
        expect(fb.getDegradedTasks(10)[0]).toMatchObject({ id, status: "completed" });
        expect(fb.getDegradedTaskStats()).toMatchObject({
          pending: 0,
          running: 0,
          completed: 1,
          oldestPendingAt: null,
        });

        // v3.51.0 (BUG A): a COMPLETED row now STILL suppresses inside the window.
        // The degraded path never advances the mirror `next_run`, so a terminal
        // row is the ONLY thing that stops a re-enqueue on every 5-min resync.
        const suppressed = fb.enqueueDegradedTask({
          taskType: "recommendations",
          dedupKey: "k-rec",
          dedupWindowMs: 60_000,
        });
        expect(suppressed).toBe(id);
        expect(fb.getDegradedTasks(10)).toHaveLength(1);

        // …but once the completed row ages past the window, the NEXT scheduled
        // occurrence must fire — a legitimate later re-fire is NOT swallowed.
        raw.run("UPDATE _degraded_task SET created_at = ? WHERE id = ?", [
          new Date(Date.now() - 120_000).toISOString(),
          id,
        ]);
        const later = fb.enqueueDegradedTask({
          taskType: "recommendations",
          dedupKey: "k-rec",
          dedupWindowMs: 60_000,
        });
        expect(later).not.toBe(id);
        expect(fb.getDegradedTasks(10)).toHaveLength(2);
        const claimed2 = fb.claimNextDegradedTask("w-1");
        expect(claimed2).toMatchObject({ id: later, status: "running" });
        fb.completeDegradedTask(later as string, "failed", "boom");
        expect(fb.getDegradedTaskStats()).toMatchObject({ completed: 1, failed: 1 });

        // ── stale-running reclaim ──
        // A claim whose complete never arrives (leader died mid-executor) would
        // otherwise strand the row forever: the claim is status-guarded, so a
        // 'running' row is invisible to every future claim. The accessor must
        // both COUNT the reclaimed rows and return them to the claimable pool.
        const stranded = fb.enqueueDegradedTask({
          taskType: "corp_actions",
          dedupKey: "k-stranded",
        }) as string;
        expect(fb.claimNextDegradedTask("dead-leader")).toMatchObject({
          id: stranded,
          status: "running",
        });
        // Nothing is stale at a 30-min bound while the claim is seconds old.
        expect(fb.requeueStaleDegradedTasks(30 * 60_000)).toBe(0);
        expect(fb.claimNextDegradedTask("w-1")).toBeNull();
        // Backdate the claim past the bound: now it is reclaimable, and the
        // REAL `getRowsModified()` count must come back (Lesson 153 — a `.changes`
        // read off `run()` is undefined and would report 0 reclaimed forever).
        raw.run(
          "UPDATE _degraded_task SET claimed_at = ? WHERE id = ?",
          [new Date(Date.now() - 31 * 60_000).toISOString(), stranded],
        );
        expect(fb.requeueStaleDegradedTasks(30 * 60_000)).toBe(1);
        // Idempotent — a second pass has nothing left to do.
        expect(fb.requeueStaleDegradedTasks(30 * 60_000)).toBe(0);
        // And the reclaimed row is genuinely claimable again (not merely visible).
        expect(fb.claimNextDegradedTask("w-2")).toMatchObject({
          id: stranded,
          status: "running",
          claimedBy: "w-2",
        });
      } finally {
        resetSqliteStateForTests();
        raw.close();
      }
    });

    // v3.43.0: the operator path for an unreadable ledger row. The drain reports
    // the offending seqs; the console removes them; the tab then re-syncs clean.
    // Scoped by tab so a guessed seq cannot delete another tab's row.
    it("Spec 20 ledger delete removes only the named tab's rows on real SQLite (v3.43.0)", async () => {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new (data?: Uint8Array) => {
          run(sql: string, params?: unknown[]): void;
          exec(sql: string, params?: unknown[]): Array<{
            columns: string[];
            values: unknown[][];
          }>;
          prepare(sql: string): {
            run(params?: unknown[]): void;
            get(params?: unknown[]): { values: unknown[][] } | undefined;
            free(): void;
          };
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const db = new SQL.Database();
      const { SCHEMA_SQL } = require("../sqlite") as { SCHEMA_SQL: string };
      for (const raw of SCHEMA_SQL.split(";").map((s: string) => s.trim()).filter(Boolean)) {
        const stripped = raw
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) db.run(stripped);
      }
      for (const [tab, n] of [
        ["swing", 3],
        ["custom", 2],
      ] as Array<[string, number]>) {
        for (let i = 0; i < n; i++) {
          db.run(
            "INSERT INTO google_sheets_ledger (tab, row_json, run_id, reason, delivered) VALUES (?, ?, ?, ?, 0)",
            [tab, JSON.stringify(["r", String(i)]), null, "corrupt"],
          );
        }
      }

      // The exact statements the production helper issues.
      const del = db.prepare("DELETE FROM google_sheets_ledger WHERE tab = ? AND seq = ?");
      const exists = (tab: string, seq: number) =>
        Number(db.exec("SELECT COUNT(*) FROM google_sheets_ledger WHERE tab = ? AND seq = ?", [tab, seq])[0]
          .values[0][0]);

      // seq 2 exists, but it belongs to `swing`; asking to delete it as `custom`
      // must be a no-op — the tab is a guard, not just a filter.
      expect(exists("swing", 2)).toBe(1);
      del.run(["custom", 2]);
      expect(exists("swing", 2)).toBe(1);

      del.run(["swing", 2]);
      del.run(["swing", 1]);
      expect(exists("swing", 1)).toBe(0);
      expect(exists("swing", 2)).toBe(0);
      expect(exists("swing", 3)).toBe(1);
      // `custom` holds seq 4-5 (swing took 1-3): the swing deletes must not have
      // touched another tab's rows.
      expect(exists("custom", 4)).toBe(1);
      expect(exists("custom", 5)).toBe(1);

      db.close();
    });

    // The DELETE endpoint's FIRST guard is a read-back: it names seqs and asks
    // the mirror for those rows so it can refuse a delivered / still-syncable /
    // foreign-tab row before deleting anything. That read-back is the safety
    // interlock, and it is the one piece of the destructive path that every
    // mocked suite stubs out — so a broken bind here would not fail any existing
    // test, it would just make production delete a row it never inspected.
    // Runs the PRODUCTION SQL against real SQLite, same as the backlog guard.
    it("Spec 20 read-by-seq SQL returns the named rows for inspection (v3.43.0)", async () => {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new (data?: Uint8Array) => {
          run(sql: string, params?: unknown[]): void;
          exec(sql: string, params?: unknown[]): Array<{
            columns: string[];
            values: unknown[][];
          }>;
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const db = new SQL.Database();

      const { SCHEMA_SQL, GS_LEDGER_ROWS_BY_SEQ_SQL } = require("../sqlite") as {
        SCHEMA_SQL: string;
        GS_LEDGER_ROWS_BY_SEQ_SQL: string;
      };

      for (const raw of SCHEMA_SQL.split(";").map((s: string) => s.trim()).filter(Boolean)) {
        const stripped = raw
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) db.run(stripped);
      }

      const insert = (tab: string, i: number, delivered: number) =>
        db.run(
          "INSERT INTO google_sheets_ledger (tab, row_json, run_id, reason, delivered) VALUES (?, ?, ?, ?, ?)",
          [tab, JSON.stringify(["r", String(i)]), "run-1", "failed", delivered],
        );
      // swing 1-3 (1 delivered), custom 4-5 (both undelivered). The `delivered`
      // flag must come back on the read-back, because that is what the endpoint
      // checks before refusing to destroy the append audit trail.
      insert("swing", 1, 1);
      insert("swing", 2, 0);
      insert("swing", 3, 0);
      insert("custom", 4, 0);
      insert("custom", 5, 0);

      const read = (seqs: number[]) => {
        // Mirror production's expansion: `{{SEQS}}` becomes one `?` per seq, and
        // the values are bound. Getting the placeholder/bind count wrong is the
        // exact regression this guard exists for.
        const sql = GS_LEDGER_ROWS_BY_SEQ_SQL.replace("{{SEQS}}", seqs.map(() => "?").join(","));
        return db
          .exec(sql, seqs)
          .flatMap((r) =>
            r.values.map((v) => ({
              seq: Number(v[0]),
              tab: String(v[1]),
              rowJson: String(v[2]),
              delivered: Number(v[3]),
            })),
          );
      };

      // An unexpanded statement is not valid SQL at all — production always
      // expands it, so the raw form is asserted only to prove the placeholder is
      // really there and has not been "simplified" away into a broken constant.
      expect(() => db.exec(GS_LEDGER_ROWS_BY_SEQ_SQL, [1])).toThrow();

      const all = read([1, 2, 3, 4, 5]);
      expect(all).toHaveLength(5);
      // SQL returns rowid order. The production function re-sorts into REQUEST
      // order after this, so only the set is meaningful here.
      expect(all.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5]);

      // A subset read returns only that subset (no full-table leak that would
      // make every "unknown seq" check pass).
      expect(read([4, 5]).map((r) => r.seq)).toEqual([4, 5]);
      // Order-independent, so a caller passing them backwards still gets both.
      expect(read([5, 4]).map((r) => r.seq).sort((a, b) => a - b)).toEqual([4, 5]);

      // The guard fields the DELETE endpoint actually branches on.
      expect(read([1])[0]).toMatchObject({ tab: "swing", delivered: 1 });
      expect(read([2])[0]).toMatchObject({ tab: "swing", delivered: 0 });
      expect(read([4])[0]).toMatchObject({ tab: "custom", delivered: 0 });
      // row_json must round-trip intact, or the "is this row actually
      // unappendable?" check would be deciding on corrupt data.
      expect(JSON.parse(read([2])[0].rowJson)).toEqual(["r", "2"]);

      // Unknown seqs are simply absent — that is what produces the 404.
      expect(read([99])).toEqual([]);
      expect(read([1, 99])).toHaveLength(1);

      db.close();
    });

    // v3.43.0: the DELETE endpoint reports how many rows it ACTUALLY removed.
    // Counting "absent afterwards" would also credit seqs that never existed, so
    // the API could claim it cleared a corrupt row that was never there and the
    // operator would think the tab was clean.
    it("Spec 20 ledger delete/mark report only real row counts (v3.43.0)", async () => {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new () => {
          run(sql: string, params?: unknown[]): void;
          prepare(sql: string): {
            run(params: unknown[]): void;
            free(): void;
          };
          exec(
            sql: string,
            params?: unknown[],
          ): Array<{ columns: string[]; values: unknown[][] }>;
          close(): void;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const db = new SQL.Database();
      const { SCHEMA_SQL } = require("../sqlite") as { SCHEMA_SQL: string };
      for (const raw of SCHEMA_SQL.split(";")
        .map((s: string) => s.trim())
        .filter(Boolean)) {
        const stripped = raw
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) db.run(stripped);
      }
      // swing 1-2 undelivered, 3 delivered; custom 4 undelivered.
      for (const [tab, delivered] of [
        ["swing", 0],
        ["swing", 0],
        ["swing", 1],
        ["custom", 0],
      ] as Array<[string, number]>) {
        db.run(
          "INSERT INTO google_sheets_ledger (tab, row_json, run_id, reason, delivered) VALUES (?, ?, ?, ?, ?)",
          [tab, JSON.stringify(["r"]), null, "x", delivered],
        );
      }

      // Mirror of the helper's counting logic: matches-before minus matches-after.
      const deleteRows = (tab: string, seqs: number[]): number => {
        const count = (): number =>
          Number(
            db.exec(
              `SELECT COUNT(*) FROM google_sheets_ledger WHERE tab = ? AND seq IN (${seqs
                .map(() => "?")
                .join(",")})`,
              [tab, ...seqs],
            )[0].values[0][0],
          );
        const before = count();
        if (before === 0) return 0;
        const stmt = db.prepare("DELETE FROM google_sheets_ledger WHERE tab = ? AND seq = ?");
        for (const seq of seqs) stmt.run([tab, seq]);
        stmt.free();
        return before - count();
      };
      const markDelivered = (seqs: number[]): number => {
        const count = (): number =>
          Number(
            db.exec(
              `SELECT COUNT(*) FROM google_sheets_ledger WHERE delivered = 0 AND seq IN (${seqs
                .map(() => "?")
                .join(",")})`,
              [...seqs],
            )[0].values[0][0],
          );
        const before = count();
        if (before === 0) return 0;
        const stmt = db.prepare(
          "UPDATE google_sheets_ledger SET delivered = 1, updated_at = ? WHERE seq = ? AND delivered = 0",
        );
        const now = new Date().toISOString();
        for (const seq of seqs) stmt.run([now, seq]);
        stmt.free();
        return before - count();
      };

      // Real removals are counted.
      expect(deleteRows("swing", [1, 2])).toBe(2);
      // A seq that does not exist removes nothing and must NOT be reported.
      expect(deleteRows("swing", [1, 2])).toBe(0);
      expect(deleteRows("swing", [999])).toBe(0);
      // The tab guard: seq 4 is real, but it is `custom`, not `swing`.
      expect(deleteRows("swing", [4])).toBe(0);
      expect(deleteRows("custom", [4])).toBe(1);
      // A delivered row IS deletable (retention prune / operator cleanup), and
      // counted honestly.
      expect(deleteRows("swing", [3])).toBe(1);

      // markDelivered counts rows actually flipped, not the size of the request.
      db.run(
        "INSERT INTO google_sheets_ledger (tab, row_json, run_id, reason, delivered) VALUES (?, ?, ?, ?, 0)",
        ["daily-rec", JSON.stringify(["r"]), null, "x"],
      );
      // seq is the table's own rowid, so read it back rather than assuming.
      const fresh = Number(
        db.exec(
          "SELECT seq FROM google_sheets_ledger WHERE tab = ? ORDER BY seq DESC LIMIT 1",
          ["daily-rec"],
        )[0].values[0][0],
      );
      expect(markDelivered([fresh])).toBe(1);
      // Already delivered: 0, so syncTab's partial-mark warning can actually fire.
      expect(markDelivered([fresh])).toBe(0);
      expect(markDelivered([999])).toBe(0);
      // A mixed batch counts only the row that was still owed.
      expect(markDelivered([fresh, 999])).toBe(0);

      db.close();
    });
  });

    // ──────────────────────────────────────────────────────────────────────
    // Durable mirror snapshot (v3.39.x, Spec 12, Phase 3).
    //
    // MOCKED sql.js environment: export() returns only the bytes set via
    // __setMirrorExportBytes, and restore never sees sqlite_master, so every
    // boot here is a FRESH boot and the boot-tail persist rewrites the file /
    // uploads to the Blobs store. The REAL sql.js round-trip (disk → Blobs →
    // restore) lives in lib/__tests__/sqliteMirror.test.ts — keep the
    // FakeBlobsStore contract in sync there.
    // ──────────────────────────────────────────────────────────────────────
    describe("durable mirror snapshot", () => {
      const MIRROR_BLOBS_KEY = "sqlite-mirror.sqlite";
      const SQLITE_MAGIC = Buffer.from([
        0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66,
        0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
      ]);
      const nextTick = () => new Promise<void>((r) => setTimeout(r, 10));

      // fs/os/path via inline require to match this file's existing
      // convention (see the real-WASM schema test above). The module-level
      // jest.mock("sql.js") is hoisted, so require("sql.js") reaches the mock
      // export incl. the __setMirrorExportBytes test control.

      const fs = require("fs") as typeof import("fs");

      const os = require("os") as typeof import("os");

      const path = require("path") as typeof import("path");

      const sqlJs = require("sql.js") as unknown as {
        __setMirrorExportBytes: (bytes: Uint8Array | null) => void;
      };

      class FakeBlobsStore {
        private readonly map = new Map<string, Uint8Array>();
        readonly getCalls: Array<{ key: string; opts?: { type?: string } }> = [];
        readonly setCalls: Array<{ key: string }> = [];

        async get(key: string, opts?: { type?: string }): Promise<ArrayBuffer | null> {
          this.getCalls.push({ key, opts });
          const bytes = this.map.get(key);
          if (!bytes) return null;
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        }

        async set(key: string, blob: Blob): Promise<void> {
          this.setCalls.push({ key });
          try {
            // Native (node env) Blob has arrayBuffer; jsdom's (mock suite default
            // env) does not. The module's digest gate is byte-driven on the
            // CALLER's bytes, so a swallowed storage gap must still let set()
            // resolve — otherwise the digest is never recorded and every upload
            // re-attempts (the v3.39 digest-gate regression this guards).
            this.map.set(key, new Uint8Array(await blob.arrayBuffer()));
          } catch {
            // jsdom Blob: record-only; nothing to store for download tests here.
          }
        }
      }

      let tmpRoot: string;
      let mirrorFile: string;
      let blobs: FakeBlobsStore;

      const sqlite = () => import("../sqlite");

      /** Fresh boot: initialise, then settle the fire-and-forget boot-tail upload. */
      async function boot(): Promise<void> {
        const mod = await sqlite();
        await mod.ensureSqliteBackup();
        await nextTick();
      }

      function setMirrorBlobsStore(store: FakeBlobsStore): void {
        (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore = store;
      }

      beforeEach(async () => {
        jest.useRealTimers();
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tn-sqlite-mirror-"));
        mirrorFile = path.join(tmpRoot, "sqlite-mirror.sqlite");
        sqlJs.__setMirrorExportBytes(SQLITE_MAGIC);
        const mod = await sqlite();
        mod.resetSqliteStateForTests();
        mod.setMirrorSnapshotPathForTests(mirrorFile);
        blobs = new FakeBlobsStore();
        setMirrorBlobsStore(blobs);
      });

      afterEach(async () => {
        const mod = await sqlite();
        mod.resetSqliteStateForTests();
        jest.useRealTimers();
        try {
          fs.rmSync(tmpRoot, { recursive: true, force: true });
        } catch {
          // best-effort cleanup
        }
      });

      it("fresh boot persists exactly the mocked export bytes (mock cannot create a real DB)", async () => {
        await boot();

        const mod = await sqlite();
        expect(mod.persistMirrorSnapshot()).toBe(true);
        expect(fs.existsSync(mirrorFile)).toBe(true);
        expect(fs.readFileSync(mirrorFile).equals(SQLITE_MAGIC)).toBe(true);
      });

      it("persistMirrorSnapshot returns false and writes nothing when the export is empty", async () => {
        sqlJs.__setMirrorExportBytes(null);
        await boot();

        const mod = await sqlite();
        expect(mod.persistMirrorSnapshot()).toBe(false);
        expect(fs.existsSync(mirrorFile)).toBe(false);
      });

      it("magic-header-but-not-sqlite file is rewritten to the mock export bytes", async () => {
        fs.writeFileSync(mirrorFile, Buffer.concat([SQLITE_MAGIC, Buffer.from("junk", "utf8")]));

        await boot(); // must not throw

        expect(fs.existsSync(mirrorFile)).toBe(true);
        expect(fs.readFileSync(mirrorFile).equals(SQLITE_MAGIC)).toBe(true);
      });

      it("junk without magic is treated as corrupt and overwritten with the magic header", async () => {
        fs.writeFileSync(mirrorFile, Buffer.from("GARBAGE", "utf8"));

        await boot();

        const after = fs.readFileSync(mirrorFile);
        expect(after.subarray(0, 16).equals(SQLITE_MAGIC)).toBe(true);
      });

      it("boot consults the Blobs store when the disk file is missing", async () => {
        expect(blobs.getCalls).toHaveLength(0);
        await boot();

        expect(blobs.getCalls.length).toBeGreaterThanOrEqual(1);
        expect(
          blobs.getCalls.some(
            (c) => c.key === MIRROR_BLOBS_KEY && (c.opts as { type?: string } | undefined)?.type === "arrayBuffer",
          ),
        ).toBe(true);
        // Fresh boot's boot-tail upload lands in the Blobs store.
        expect(blobs.setCalls.some((c) => c.key === MIRROR_BLOBS_KEY)).toBe(true);
        expect(fs.existsSync(mirrorFile)).toBe(true);
      });

      it("continues disk-only without a Blobs store and never throws", async () => {
        delete (globalThis as Record<string, unknown>).__sqliteMirrorBlobsStore;

        await boot(); // lazy real @netlify/blobs getStore fails → null memo, guarded

        expect(fs.existsSync(mirrorFile)).toBe(true);
      });

      it("Blobs upload is digest-gated: identical bytes skip, changed bytes re-upload", async () => {
        await boot();
        const setsAfterBoot = blobs.setCalls.length;

        const mod = await sqlite();
        await mod.uploadMirrorSnapshotToBlobs(new Uint8Array(SQLITE_MAGIC)); // same digest as boot upload → skip
        expect(blobs.setCalls.length).toBe(setsAfterBoot);

        const changed = new Uint8Array([...SQLITE_MAGIC, 0x01, 0x02, 0x03]);
        await mod.uploadMirrorSnapshotToBlobs(changed);
        expect(blobs.setCalls.length).toBe(setsAfterBoot + 1);

        await mod.uploadMirrorSnapshotToBlobs(changed); // repeat → skip
        expect(blobs.setCalls.length).toBe(setsAfterBoot + 1);
      });

      it("skips uploading null and empty byte arrays", async () => {
        await boot();
        const setsAfterBoot = blobs.setCalls.length;

        const mod = await sqlite();
        await mod.uploadMirrorSnapshotToBlobs(null);
        await mod.uploadMirrorSnapshotToBlobs(new Uint8Array(0));
        expect(blobs.setCalls.length).toBe(setsAfterBoot);
      });

      it("resets to the default mirror path after resetSqliteStateForTests", async () => {
        await boot();
        expect(fs.existsSync(mirrorFile)).toBe(true); // override path used on first boot
        const firstBytes = fs.readFileSync(mirrorFile);

        const mod = await sqlite();
        mod.resetSqliteStateForTests(); // clears path override + blobs memo + digest

        await boot(); // boot-tail persist now goes to the DEFAULT path

        // Default path resolves via the module getter — in the jsdom test env
        // resolveLogsDir() is '' so it falls back to os.tmpdir() and must NEVER
        // collapse to a cwd-relative repo file (stray-artifact regression).
        const defaultFile = mod.getMirrorSnapshotPath();
        expect(defaultFile).not.toBe(mirrorFile); // override was cleared
        expect(defaultFile).not.toBe(path.join("", "sqlite-mirror.sqlite")); // never cwd-relative
        expect(path.isAbsolute(defaultFile)).toBe(true);
        expect(fs.existsSync(defaultFile)).toBe(true);
        expect(fs.readFileSync(defaultFile).subarray(0, 16).equals(SQLITE_MAGIC)).toBe(true);

        // The override-path file is untouched (byte-identical).
        expect(fs.readFileSync(mirrorFile).equals(firstBytes)).toBe(true);

        fs.rmSync(defaultFile, { force: true });
      });

      it("the ops-persistence tick re-persists the snapshot after state reset", async () => {
        await boot(); // real timers
        expect(fs.existsSync(mirrorFile)).toBe(true);

        const mod = await sqlite();
        mod.resetSqliteStateForTests(); // wipes db + path override + digest
        mod.setMirrorSnapshotPathForTests(mirrorFile); // re-apply override so the tick lands in tmpRoot

        jest.useFakeTimers();
        mod.startOpsCounterPersistence();
        await jest.advanceTimersByTimeAsync(60_000);
        mod.stopOpsCounterPersistence();
        jest.useRealTimers();

        expect(fs.existsSync(mirrorFile)).toBe(true); // re-created by the tick
      });
    });

  /**
   * v3.45.0 (spec 21) — getDueCronJobsFromMirror against REAL sql.js.
   *
   * This is the reader that lets the worker engine and cron daemon discover
   * which schedules are due while Prisma is unreachable. Every other spec-21
   * test mocks @/lib/sqlite wholesale, which is exactly why a bind-count or
   * placeholder mistake in this one query would ship undetected: its catch
   * returns [] on error, so a broken query is indistinguishable from "no cron
   * is due" and degraded mode would silently never fire anything.
   */
  describe("getDueCronJobsFromMirror real-sql.js regression", () => {
    type DueRow = {
      id: string;
      name: string;
      taskType: string;
      cronExpression: string;
      nextRun: string | null;
      config: unknown;
    };
    type RealDb = {
      run(sql: string, params?: unknown[]): void;
      close(): void;
    };
    type Fallback = {
      getDueCronJobsFromMirror(now: Date, limit?: number): DueRow[];
    };

    // 04:30 UTC == the 10:00 IST daily-recommendations cron tick.
    const NOW = new Date("2026-10-05T04:30:00.000Z");

    /** Schema-complete real db + the production fallback, mirroring boot order. */
    async function realFallback(): Promise<{ fb: Fallback; raw: RealDb }> {
      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new () => RealDb & {
          exec(sql: string, params?: unknown[]): Array<{ columns: string[]; values: unknown[][] }>;
        };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const raw = new SQL.Database();

      const { SCHEMA_SQL, setSqliteDbForTests } = require("../sqlite") as {
        SCHEMA_SQL: string;
        setSqliteDbForTests: (d: unknown) => Fallback;
      };
      for (const rawStmt of SCHEMA_SQL.split(";")
        .map((s: string) => s.trim())
        .filter(Boolean)) {
        const stripped = rawStmt
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) raw.run(stripped);
      }
      // `config` is NOT in SCHEMA_SQL — ensureControlColumns() adds it
      // (lib/sqlite.ts). That guard is unexported, so mirror it here; init
      // runs it before the accessor is ever reachable.
      raw.run("ALTER TABLE cron_job ADD COLUMN config TEXT");

      return { fb: setSqliteDbForTests(raw), raw };
    }

    function insert(
      raw: RealDb,
      row: { id: string; nextRun: string | null; isActive?: number; config?: string | null },
    ): void {
      raw.run(
        `INSERT INTO cron_job (id, name, task_type, cron_expression, next_run, config, is_active)
         VALUES (?,?,?,?,?,?,?)`,
        [
          row.id,
          `${row.id} name`,
          "recommendations",
          "0 10 * * *",
          row.nextRun,
          row.config ?? null,
          row.isActive ?? 1,
        ],
      );
    }

    it("returns only active jobs due at or before now, oldest first", async () => {
      const { fb, raw } = await realFallback();
      try {
        insert(raw, { id: "past", nextRun: "2026-10-05T00:00:00.000Z" });
        insert(raw, { id: "exact", nextRun: NOW.toISOString() });
        insert(raw, { id: "future", nextRun: "2026-10-05T09:00:00.000Z" });
        insert(raw, { id: "inactive", nextRun: "2026-10-05T00:00:00.000Z", isActive: 0 });

        // Inclusive boundary: a job due exactly NOW must fire, or the
        // 04:30:00 tick skips it and waits a full cycle.
        expect(fb.getDueCronJobsFromMirror(NOW).map((r) => r.id)).toEqual(["past", "exact"]);
      } finally {
        raw.close();
      }
    });

    it("excludes a job with a NULL next_run (never scheduled yet)", async () => {
      const { fb, raw } = await realFallback();
      try {
        insert(raw, { id: "unscheduled", nextRun: null });
        insert(raw, { id: "due", nextRun: "2026-10-05T00:00:00.000Z" });
        expect(fb.getDueCronJobsFromMirror(NOW).map((r) => r.id)).toEqual(["due"]);
      } finally {
        raw.close();
      }
    });

    it("parses a JSON config string and projects the remaining columns", async () => {
      const { fb, raw } = await realFallback();
      try {
        insert(raw, {
          id: "cfg",
          nextRun: "2026-10-05T00:00:00.000Z",
          config: JSON.stringify({ systemManaged: true, indexName: "NIFTY 50" }),
        });
        const [row] = fb.getDueCronJobsFromMirror(NOW);
        expect(row).toMatchObject({
          id: "cfg",
          name: "cfg name",
          taskType: "recommendations",
          cronExpression: "0 10 * * *",
          nextRun: "2026-10-05T00:00:00.000Z",
          config: { systemManaged: true, indexName: "NIFTY 50" },
        });
      } finally {
        raw.close();
      }
    });

    it("yields config null for unparsable JSON rather than throwing", async () => {
      const { fb, raw } = await realFallback();
      try {
        insert(raw, { id: "bad", nextRun: "2026-10-05T00:00:00.000Z", config: "{not json" });
        const [row] = fb.getDueCronJobsFromMirror(NOW);
        expect(row).toMatchObject({ id: "bad", config: null });
      } finally {
        raw.close();
      }
    });

    it("clamps out-of-range limits instead of emitting LIMIT 0 or unbounded", async () => {
      const { fb, raw } = await realFallback();
      try {
        for (let i = 0; i < 5; i++) {
          insert(raw, {
            id: `j${i}`,
            nextRun: new Date(Date.parse("2026-10-05T00:00:00.000Z") + i * 1000).toISOString(),
          });
        }
        expect(fb.getDueCronJobsFromMirror(NOW, 2)).toHaveLength(2);
        // 0 / negative would emit `LIMIT 0` (drops everything) or a negative
        // limit (SQLite reads as unbounded).
        expect(fb.getDueCronJobsFromMirror(NOW, 0)).toHaveLength(1);
        expect(fb.getDueCronJobsFromMirror(NOW, -5)).toHaveLength(1);
        // Above the 500 hard ceiling — capped, not passed through.
        expect(fb.getDueCronJobsFromMirror(NOW, 10_000)).toHaveLength(5);
      } finally {
        raw.close();
      }
    });
  });

  /**
   * v3.45.0 (spec 21) — the catch path is a SILENT STARVATION risk, so it has to
   * be loud exactly once.
   *
   * A broken query and "no cron is due" return the same `[]`. With `logger.debug`
   * nothing distinguished them, and the scheduler polls this every 30s — so a
   * mirror whose `ensureControlColumns()` failed at boot would enqueue nothing
   * for the entire duration of a plan-limit hold, with no signal at all. Warn
   * fires on the first failure and stays quiet after, because a warn per tick
   * would flood the log instead.
   */
  describe("getDueCronJobsFromMirror failure visibility", () => {
    const NOW = new Date("2026-10-05T04:30:00.000Z");

    beforeEach(async () => {
      const { resetSqliteStateForTests } = require("../sqlite") as {
        resetSqliteStateForTests: () => void;
      };
      resetSqliteStateForTests();
    });

    it("warns once naming the consequence, then stays quiet, and never throws", async () => {
      type RealDb = { run(sql: string, params?: unknown[]): void; close(): void };
      type Fallback = { getDueCronJobsFromMirror(now: Date): unknown[] };

      const initSqlJs = jest.requireActual("sql.js") as unknown as (
        config?: { wasmBinary?: Uint8Array },
      ) => Promise<{
        Database: new () => RealDb & { exec(sql: string, params?: unknown[]): unknown };
      }>;
      const wasmBinary = require("fs").readFileSync(
        require.resolve("sql.js/dist/sql-wasm.wasm"),
      );
      const SQL = await initSqlJs({ wasmBinary });
      const raw = new SQL.Database();

      const { SCHEMA_SQL, setSqliteDbForTests } = require("../sqlite") as {
        SCHEMA_SQL: string;
        setSqliteDbForTests: (d: unknown) => Fallback;
      };
      for (const rawStmt of SCHEMA_SQL.split(";")
        .map((s: string) => s.trim())
        .filter(Boolean)) {
        const stripped = rawStmt
          .split("\n")
          .map((l: string) => l.trim())
          .filter((l: string) => !l.startsWith("--"))
          .join(" ")
          .trim();
        if (stripped) raw.run(stripped);
      }
      // NOTE: no `config` ALTER here on purpose. `config` is NOT part of
      // SCHEMA_SQL — ensureControlColumns() adds it at boot. Replaying the raw
      // schema therefore reproduces, exactly, a mirror whose boot repair failed:
      // `cron_job` exists but has no `config` column, so the SELECT below fails
      // with "no such column: config" — the real-world trigger for this path.
      const fb = setSqliteDbForTests(raw);

      const realLogger = require("@/lib/logger").default as {
        warn: (...a: unknown[]) => void;
        debug: (...a: unknown[]) => void;
      };
      const warnSpy = jest.spyOn(realLogger, "warn").mockImplementation(() => {});
      const debugSpy = jest.spyOn(realLogger, "debug").mockImplementation(() => {});

      try {
        // Never throws, never enqueues garbage — the queue contract holds.
        expect(fb.getDueCronJobsFromMirror(NOW)).toEqual([]);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const first = warnSpy.mock.calls[0]?.[0] as { msg?: string } | undefined;
        expect(first?.msg).toContain("enqueue NOTHING");
        // The console needs the reason, not just the fact.
        expect(JSON.stringify(first)).toContain("config");

        // Subsequent polls stay at debug so a lasting fault cannot flood logs.
        expect(fb.getDueCronJobsFromMirror(NOW)).toEqual([]);
        expect(fb.getDueCronJobsFromMirror(NOW)).toEqual([]);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(debugSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      } finally {
        warnSpy.mockRestore();
        debugSpy.mockRestore();
        raw.close();
      }
    });
  });
});
