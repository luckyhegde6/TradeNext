/**
 * Tests for chartinkScreenerService (v3.5.5).
 *
 * Covers the full-run lifecycle (clean table → re-insert whole dataset),
 * the 72h TTL (expiresAt) semantics, definition upserts, normalization of
 * captured rows, and the stale/never-run read flags.
 */

// ─── Mocks (MUST be before any imports — SWC hoists jest.mock) ─────────

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

jest.mock("@/lib/prisma", () => {
  const screenerUpsert = jest.fn();
  const screenerUpdate = jest.fn();
  const screenerAll = jest.fn();
  const screenerOrderBy: jest.Mock = jest.fn();
  const whereScreener: jest.Mock = jest.fn();
  whereScreener.mockReturnValue({ update: screenerUpdate, orderBy: screenerOrderBy });
  screenerOrderBy.mockReturnValue({ all: screenerAll });

  const runCreate = jest.fn();
  const runUpdate = jest.fn();
  const runAll = jest.fn();
  const runSelect: jest.Mock = jest.fn();
  const runLimit: jest.Mock = jest.fn();
  const runOrderBy: jest.Mock = jest.fn();
  const whereRun: jest.Mock = jest.fn();
  whereRun.mockReturnValue({ update: runUpdate, orderBy: runOrderBy });
  runOrderBy.mockReturnValue({ limit: runLimit });
  runLimit.mockReturnValue({ select: runSelect });
  runSelect.mockReturnValue({ all: runAll });

  const resultCreateAll = jest.fn();
  const resultDeleteAndCount = jest.fn();
  const resultAll = jest.fn();
  const resultOrderBy: jest.Mock = jest.fn();
  const whereResult: jest.Mock = jest.fn();
  whereResult.mockReturnValue({
    deleteAndCount: resultDeleteAndCount,
    where: whereResult,
    orderBy: resultOrderBy,
  });
  resultOrderBy.mockReturnValue({ all: resultAll });

  return {
    __esModule: true,
    db8: {
      orm: {
        public: {
          ChartinkScreener: {
            upsert: screenerUpsert,
            where: whereScreener,
            orderBy: screenerOrderBy,
          },
          ChartinkScreenerRun: { create: runCreate, where: whereRun },
          ChartinkScreenerResult: { createAll: resultCreateAll, where: whereResult },
        },
      },
    },
    __mocks: {
      screenerUpsert,
      screenerUpdate,
      screenerAll,
      screenerOrderBy,
      whereScreener,
      runCreate,
      runUpdate,
      runAll,
      runSelect,
      runLimit,
      runOrderBy,
      whereRun,
      resultCreateAll,
      resultDeleteAndCount,
      resultAll,
      resultOrderBy,
      whereResult,
    },
  };
});

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  normalizeCapturedRows,
  upsertChartinkScreener,
  startChartinkRun,
  insertChartinkRunResults,
  completeChartinkTemplateRun,
  failChartinkRun,
  completeChartinkRun,
  clearChartinkResults,
  pruneExpiredChartinkResults,
  getChartinkScreeners,
  getChartinkScreenerResults,
  runFullChartinkSync,
  CHARTINK_SCREENER_TTL_HOURS,
  type ChartinkCapturedRow,
} from "@/lib/services/chartinkScreenerService";

const mocks = require("@/lib/prisma").__mocks as Record<string, jest.Mock>;

// ─── Fixtures ─────────────────────────────────────────────────────────────

const templateProfitJump = {
  id: "fundamental.profit-jump-by-200",
  name: "Profit jump by 200%",
  url: "https://chartink.com/scanner/profit-jump-by-200",
  categoryId: "fundamental",
  scanClause: "( {cash} ( yearly net profit/reported profit after tax > ... ) )",
};

/** Wire-format rows as captured from /screener/process (aliases). */
const wireRows: Array<Record<string, unknown>> = [
  {
    sr: 1,
    nsecode: "TIJARIA",
    name: "Tijaria Polypipes Ltd.",
    bsecode: "538629",
    "scan-column-default-close": 14.506,
    "scan-column-default-percent-change": 15.913,
    "default-percent-change-conditional-filters-color": 1,
    "scan-column-default-volume": 2482221,
    extra: "kept",
  },
  {
    sr: 2,
    nsecode: "", // OTC/inactive — must be dropped
    name: "No NSE code",
  },
  {
    sr: 3,
    nsecode: "RELCAPITAL",
    name: "Reliance Capital Ltd.",
    bsecode: "541493",
    "scan-column-default-close": 11.19,
    "scan-column-default-percent-change": -4.85,
    "default-percent-change-conditional-filters-color": 2,
  },
];

const capturedRows: ChartinkCapturedRow[] = [
  {
    symbol: "TIJARIA",
    name: "Tijaria Polypipes Ltd.",
    bsecode: "538629",
    close: 14.506,
    changePercent: 15.913,
    volume: 2482221,
    conditionFlag: 1,
    raw: wireRows[0],
  },
  {
    symbol: "RELCAPITAL",
    name: "Reliance Capital Ltd.",
    bsecode: "541493",
    close: 11.19,
    changePercent: -4.85,
    volume: 0,
    conditionFlag: 2,
    raw: wireRows[2],
  },
];

// ─── Tests ────────────────────────────────────────────────────────────────

describe("normalizeCapturedRows", () => {
  test("maps wire aliases to ChartinkCapturedRow", () => {
    const out = normalizeCapturedRows(wireRows);
    expect(out).toHaveLength(2); // empty nsecode row dropped
    expect(out[0]).toMatchObject({
      symbol: "TIJARIA",
      name: "Tijaria Polypipes Ltd.",
      bsecode: "538629",
      close: 14.506,
      changePercent: 15.913,
      volume: 2482221,
      conditionFlag: 1,
    });
    expect(out[0].raw).toEqual(wireRows[0]);
  });

  test("drops rows without an NSE code", () => {
    expect(normalizeCapturedRows(wireRows).map((r) => r.symbol)).toEqual([
      "TIJARIA",
      "RELCAPITAL",
    ]);
  });

  test("handles empty input", () => {
    expect(normalizeCapturedRows([])).toEqual([]);
  });

  test("falls back to pChange/close aliases", () => {
    const out = normalizeCapturedRows([
      { nsecode: "ABC", "pChange": 1.5, close: 100, volume: 50 },
    ]);
    expect(out[0]).toMatchObject({ changePercent: 1.5, close: 100, volume: 50 });
  });
});

describe("upsertChartinkScreener", () => {
  beforeEach(() => jest.clearAllMocks());

  test("upserts a definition row from a registry template", async () => {
    await upsertChartinkScreener(
      templateProfitJump,
      "Fundamental Scans",
    );

    expect(mocks.screenerUpsert).toHaveBeenCalledWith({
      update: {
        name: templateProfitJump.name,
        url: templateProfitJump.url,
        categoryId: "fundamental",
        categoryName: "Fundamental Scans",
        scanClause: templateProfitJump.scanClause,
        debugClause: null,
        columnClause: null,
        backtestMaxRows: null,
      },
      create: {
        id: templateProfitJump.id,
        name: templateProfitJump.name,
        url: templateProfitJump.url,
        categoryId: "fundamental",
        categoryName: "Fundamental Scans",
        scanClause: templateProfitJump.scanClause,
        debugClause: null,
        columnClause: null,
        backtestMaxRows: null,
      },
    });
  });
});

describe("run lifecycle", () => {
  beforeEach(() => jest.clearAllMocks());

  test("startChartinkRun creates a running run row", async () => {
    mocks.runCreate.mockResolvedValue({
      id: "run-1",
      status: "running",
      ttlHours: 72,
    } as never);

    const runId = await startChartinkRun();

    expect(runId).toBe("run-1");
    expect(mocks.runCreate).toHaveBeenCalledWith({ status: "running", ttlHours: 72 });
  });

  test("insertChartinkRunResults chunks rows with TTL expiration", async () => {
    const rows = Array.from({ length: 600 }, (_, i) => ({
      symbol: `S${i}`,
      close: 10,
      changePercent: 1,
      volume: 100,
      raw: {},
    }));
    const before = Date.now();

    await insertChartinkRunResults("run-1", "screener-1", rows, 72);

    expect(mocks.resultCreateAll).toHaveBeenCalledTimes(3); // 600/250 chunks
    const firstCall = mocks.resultCreateAll.mock.calls[0][0];
    const row0 = firstCall[0];
    expect(row0).toMatchObject({
      runId: "run-1",
      screenerId: "screener-1",
      symbol: "S0",
      expiresAt: expect.any(Date),
    });
    // TTL = capturedAt + 72h
    const ttlMs = row0.expiresAt.getTime() - row0.capturedAt.getTime();
    expect(ttlMs).toBe(72 * 60 * 60 * 1000);
    expect(row0.capturedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  test("insertChartinkRunResults skips empty rows", async () => {
    await insertChartinkRunResults("run-1", "screener-1", []);
    expect(mocks.resultCreateAll).not.toHaveBeenCalled();
  });

  test("completeChartinkTemplateRun sets lastRunAt/nextRunAt + resultCount", async () => {
    mocks.screenerUpdate.mockResolvedValue({} as never);

    await completeChartinkTemplateRun("screener-1", 42, 72, { scanlinkId: "scanlink:x" });

    expect(mocks.whereScreener).toHaveBeenCalledWith({ id: "screener-1" });
    const call = mocks.screenerUpdate.mock.calls.find((c) => c[0].resultCount === 42)?.[0];
    expect(call).toBeDefined();
    expect(call.lastRunAt).toEqual(expect.any(Date));
    // nextRunAt = lastRunAt + 72h
    const ttlMs = call.nextRunAt.getTime() - call.lastRunAt.getTime();
    expect(ttlMs).toBe(72 * 60 * 60 * 1000);
  });

  test("failChartinkRun marks run failed with error", async () => {
    await failChartinkRun("run-1", "boom");
    expect(mocks.whereRun).toHaveBeenCalledWith({ id: "run-1" });
    expect(mocks.runUpdate).toHaveBeenCalledWith({
      status: "failed",
      error: "boom",
      finishedAt: expect.any(Date),
    });
  });

  test("completeChartinkRun marks run completed with totals", async () => {
    await completeChartinkRun("run-1", 3, 425);
    expect(mocks.whereRun).toHaveBeenCalledWith({ id: "run-1" });
    expect(mocks.runUpdate).toHaveBeenCalledWith({
      status: "completed",
      finishedAt: expect.any(Date),
      screenersRun: 3,
      rowsInserted: 425,
    });
  });
});

describe("clear + prune (TTL maintenance)", () => {
  beforeEach(() => jest.clearAllMocks());

  test("clearChartinkResults deletes every result row (full-run clean)", async () => {
    mocks.resultDeleteAndCount.mockResolvedValue(900 as never);
    const count = await clearChartinkResults();
    expect(count).toBe(900);
    expect(mocks.resultDeleteAndCount).toHaveBeenCalledTimes(1);
    const filter = mocks.whereResult.mock.calls[0][0];
    const proxy = { id: { isNotNull: jest.fn() } };
    filter(proxy);
    expect(proxy.id.isNotNull).toHaveBeenCalled();
  });

  test("pruneExpiredChartinkResults deletes rows past expiresAt", async () => {
    mocks.resultDeleteAndCount.mockResolvedValue(3 as never);
    const now = new Date("2026-08-11T12:00:00Z");
    const count = await pruneExpiredChartinkResults(now);
    expect(count).toBe(3);
    const filter = mocks.whereResult.mock.calls[0][0];
    const proxy = { expiresAt: { lt: jest.fn((v: Date) => v) } };
    filter(proxy);
    expect(proxy.expiresAt.lt).toHaveBeenCalledWith(now);
  });
});

describe("getChartinkScreeners (read flags)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Clear the staticCache so each test hits the DB mock, not a cached result
    // from a prior test (Phase 1b added a 5-min NodeCache to getChartinkScreeners).

    const { staticCache } = require("@/lib/cache") as { staticCache: { del: (k: string) => void } };
    staticCache.del("chartink:screeners:overview");
  });

  const def = (overrides: Partial<Record<string, unknown>>) => ({
    id: "screener-1",
    name: "Profit jump by 200%",
    url: "https://chartink.com/scanner/profit-jump-by-200",
    categoryId: "fundamental",
    categoryName: "Fundamental Scans",
    scanClause: "( {cash} ... )",
    enabled: true,
    lastRunAt: new Date(),
    nextRunAt: new Date(),
    resultCount: 3,
    ...overrides,
  });

  test("screener never run is stale", async () => {
    mocks.screenerAll.mockResolvedValue([
      def({ lastRunAt: null, nextRunAt: null, resultCount: 0 }),
    ] as never);

    const out = await getChartinkScreeners();
    expect(out[0].stale).toBe(true);
    expect(out[0].fetchable).toBe(true);
    expect(out[0].enabled).toBe(true);
  });

  test("screener with future nextRunAt is fresh", async () => {
    const farFuture = new Date(Date.now() + 36 * 60 * 60 * 1000);
    mocks.screenerAll.mockResolvedValue([
      def({ nextRunAt: farFuture }),
    ] as never);

    const out = await getChartinkScreeners();
    expect(out[0].stale).toBe(false);
  });

  test("screener with passed nextRunAt is stale (TTL expired)", async () => {
    const past = new Date(Date.now() - 1000);
    mocks.screenerAll.mockResolvedValue([
      def({ nextRunAt: past }),
    ] as never);

    const out = await getChartinkScreeners();
    expect(out[0].stale).toBe(true);
  });

  test("catalog-only template (no scanClause) is not fetchable", async () => {
    mocks.screenerAll.mockResolvedValue([
      def({ scanClause: null }),
    ] as never);

    const out = await getChartinkScreeners();
    expect(out[0].fetchable).toBe(false);
  });

  test("filters by categoryId when provided", async () => {
    mocks.screenerAll.mockResolvedValue([] as never);
    await getChartinkScreeners({ categoryId: "bearish" });
    expect(mocks.whereScreener).toHaveBeenCalledWith({ categoryId: "bearish" });
    const order = mocks.screenerOrderBy.mock.calls[0][0] as Array<(f: unknown) => unknown>;
    const proxy = { categoryId: { asc: jest.fn() }, name: { asc: jest.fn() } };
    order.forEach((fn) => fn(proxy));
    expect(proxy.categoryId.asc).toHaveBeenCalled();
    expect(proxy.name.asc).toHaveBeenCalled();
  });
});

describe("getChartinkScreenerResults (TTL reads)", () => {
  beforeEach(() => jest.clearAllMocks());

  test("returns empty when the screener has no runs", async () => {
    mocks.runAll.mockResolvedValue([] as never);
    const out = await getChartinkScreenerResults("screener-1");
    expect(out).toEqual([]);
  });

  test("filters expired rows unless includeStale", async () => {
    mocks.runAll.mockResolvedValue([
      { id: "run-1", ttlHours: 72, startedAt: new Date() },
    ] as never);
    mocks.resultAll.mockResolvedValue([
      { symbol: "TIJARIA", name: "x", bsecode: "1", close: 14.5, changePercent: 2, volume: 3, conditionFlag: 1, raw: {}, expiresAt: new Date() },
    ] as never);

    await getChartinkScreenerResults("screener-1");
    expect(mocks.whereResult).toHaveBeenCalledWith({ runId: "run-1", screenerId: "screener-1" });
    const expiryFilter = mocks.whereResult.mock.calls[1][0];
    const proxy = { expiresAt: { gt: jest.fn((v: Date) => v) } };
    expiryFilter(proxy);
    expect(proxy.expiresAt.gt).toHaveBeenCalledWith(expect.any(Date));
    expect(mocks.resultOrderBy).toHaveBeenCalled();

    mocks.whereResult.mockClear();
    await getChartinkScreenerResults("screener-1", { includeStale: true });
    expect(mocks.whereResult).toHaveBeenCalledTimes(1); // no expiry filter
    expect(mocks.whereResult).toHaveBeenCalledWith({ runId: "run-1", screenerId: "screener-1" });
  });
});

describe("runFullChartinkSync (full-run clean + re-insert)", () => {
  beforeEach(() => jest.clearAllMocks());

  test("cleans the whole table then inserts all captures under one run", async () => {
    mocks.runCreate.mockResolvedValue({ id: "run-1" } as never);
    mocks.resultDeleteAndCount.mockResolvedValue({ count: 999 } as never);
    mocks.resultCreateAll.mockResolvedValue({ count: 2 } as never);
    mocks.screenerUpdate.mockResolvedValue({} as never);
    mocks.runUpdate.mockResolvedValue({} as never);

    const result = await runFullChartinkSync([
      { templateId: "a", rows: capturedRows },
      { templateId: "b", rows: [] },
    ]);

    expect(result).toEqual({ runId: "run-1", screenersRun: 2, rowsInserted: 2 });

    // 1. clean
    expect(mocks.resultDeleteAndCount).toHaveBeenCalledWith();
    // 2. per-template inserts under the same run (both templates processed;
    //    "b" had no rows so only "a" inserted)
    const insertCalls = mocks.resultCreateAll.mock.calls;
    expect(insertCalls).toHaveLength(1); // only template "a" had rows
    expect(insertCalls[0][0][0].runId).toBe("run-1");
    expect(insertCalls[0][0]).toHaveLength(2);
    // 3. completed with totals
    const doneCall = mocks.runUpdate.mock.calls.find(
      (c) => (c[0] as { status?: string })?.status === "completed",
    );
    expect(doneCall?.[0]).toMatchObject({
      screenersRun: 2,
      rowsInserted: 2,
    });
  });

  test("marks run failed when insertion throws", async () => {
    mocks.runCreate.mockResolvedValue({ id: "run-1" } as never);
    mocks.resultDeleteAndCount.mockResolvedValue({ count: 0 } as never);
    mocks.resultCreateAll.mockRejectedValue(
      new Error("db down"),
    );

    await expect(
      runFullChartinkSync([{ templateId: "a", rows: capturedRows }]),
    ).rejects.toThrow("db down");

    const failCall = mocks.runUpdate.mock.calls.find(
      (c) => (c[0] as { status?: string })?.status === "failed",
    );
    expect(failCall?.[0]).toMatchObject({
      status: "failed",
      error: "db down",
    });
  });
});

describe("TTL constant", () => {
  test("exposes 72h default", () => {
    expect(CHARTINK_SCREENER_TTL_HOURS).toBe(72);
  });
});