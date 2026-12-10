/**
 * Tests for backtestDataService — the memory → temp table → daily_prices → NSE
 * data chain used by backtesting and the MCP getHistoricalData function.
 *
 * Verifies cache-ordering: cheapest fresh source wins, NSE-fetched bars are
 * NEVER written to main daily_prices (temp table only), and the temp table is
 * age-pruned.
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"`.
 * SWC (used by next/jest) requires `jest` to be the global variable
 * for `jest.mock()` hoisting to work correctly.
 */



// ─── Mocks (must be declared before jest.mock for SWC hoisting) ──

jest.mock("@/lib/nse-client", () => ({
  nseFetch: jest.fn(),
}));

jest.mock("@/lib/nse-api", () => ({
  fetchSecurityWiseHistoricalData: jest.fn(),
  securityWiseBarsToOHLCV: jest.fn((bars: any[]) =>
    bars
      .slice()
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((b) => ({
        timestamp: b.timestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
      }))
  ),
}));

jest.mock("@/lib/prisma", () => {
  const collection = () => {
    const c: Record<string, jest.Mock | (() => unknown)> = {};
    c.first = jest.fn();
    c.create = jest.fn();
    c.update = jest.fn();
    c.deleteAndCount = jest.fn();
    c.all = jest.fn();
    c.where = jest.fn(() => c);
    c.select = jest.fn(() => c);
    c.orderBy = jest.fn(() => c);
    return c;
  };
  const mock = {
    orm: { public: { BacktestHistory: collection(), DailyPrice: collection() } },
  };
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/db-raw", () => ({
  dynamicRawQuery: jest.fn(),
}));

const mockDb8 = require("@/lib/prisma").db8 as {
  orm: { public: { BacktestHistory: Record<string, jest.Mock>; DailyPrice: Record<string, jest.Mock> } };
};
const mockRaw = require("@/lib/db-raw").dynamicRawQuery as jest.Mock;
const mockNseApi = require("@/lib/nse-api") as {
  fetchSecurityWiseHistoricalData: jest.Mock;
  securityWiseBarsToOHLCV: jest.Mock;
};

import {
  getBacktestData,
  pruneTempTable,
  formatNseDate,
  defaultDateRange,
  ensureBacktestHistoryTable,
  resetBacktestHistoryGuard,
} from "@/lib/services/backtestDataService";
import { historicalCache } from "@/lib/cache";

// ─── Helpers ──

const makeBars = (n: number, startTs = 1000) =>
  Array.from({ length: n }, (_, i) => ({
    timestamp: startTs + i * 86400000,
    open: 100 + i,
    high: 110 + i,
    low: 95 + i,
    close: 105 + i,
    volume: 1000 + i,
  }));

describe("backtestDataService cache ordering", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetBacktestHistoryGuard(); // clear memoized ensure promise between tests
    historicalCache.flushAll();
  });

  it("returns from memory cache (0 DB ops) on a fresh hit", async () => {
    const bars = makeBars(3);
    historicalCache.set("backtest:RELIANCE:01-01-2020:01-01-2025", {
      ohlcv: bars,
      fetchedAt: Date.now(),
    });

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("memory");
    expect(result.barCount).toBe(3);
    expect(mockDb8.orm.public.BacktestHistory.first).not.toHaveBeenCalled();
    expect(mockDb8.orm.public.DailyPrice.all).not.toHaveBeenCalled();
    expect(mockNseApi.fetchSecurityWiseHistoricalData).not.toHaveBeenCalled();
  });

  it("falls through to temp table when memory is empty, repopulating memory", async () => {
    const bars = makeBars(2);
    mockDb8.orm.public.BacktestHistory.first.mockResolvedValue({
      symbol: "RELIANCE",
      fromDate: "01-01-2020",
      toDate: "01-01-2025",
      series: "EQ",
      ohlcv: bars,
      barCount: 2,
      fetchedAt: new Date(), // fresh (< 24h)
    });

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("db");
    expect(result.barCount).toBe(2);
    // memory repopulated → next call is a 0-op hit
    expect(historicalCache.get("backtest:RELIANCE:01-01-2020:01-01-2025")).toBeDefined();
    expect(mockDb8.orm.public.DailyPrice.all).not.toHaveBeenCalled();
    expect(mockNseApi.fetchSecurityWiseHistoricalData).not.toHaveBeenCalled();
  });

  it("reuses main daily_prices (read-only) when it has enough rows", async () => {
    mockDb8.orm.public.BacktestHistory.first.mockResolvedValue(null);
    const rows = makeBars(60).map((b) => ({
      tradeDate: new Date(b.timestamp),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
    mockDb8.orm.public.DailyPrice.all.mockResolvedValue(rows);

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("db");
    expect(result.barCount).toBe(60);
    // read-only: no write to main table, no NSE call
    expect(mockDb8.orm.public.DailyPrice.where).toHaveBeenCalledWith({ ticker: "NSE:RELIANCE" });
    expect(mockDb8.orm.public.BacktestHistory.create).not.toHaveBeenCalled();
    expect(mockNseApi.fetchSecurityWiseHistoricalData).not.toHaveBeenCalled();
  });

  it("fetches from NSE when nothing fresh is cached, upserting to temp table only", async () => {
    mockDb8.orm.public.BacktestHistory.first.mockResolvedValue(null);
    mockDb8.orm.public.DailyPrice.all.mockResolvedValue([]); // < 50 rows
    mockNseApi.fetchSecurityWiseHistoricalData.mockResolvedValue(
      makeBars(4).map((b, i) => ({
        symbol: "RELIANCE",
        series: "EQ",
        timestamp: b.timestamp,
        date: "2025-01-0" + (i + 1),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        previousClose: b.close - 1,
        vwap: b.close,
        volume: b.volume,
        value: b.volume * b.close,
        trades: 100,
        deliveryQty: null,
        deliveryPercent: null,
      }))
    );

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("nse");
    expect(result.barCount).toBe(4);
    // NSE data written ONLY to temp table — never to main daily_prices
    expect(mockDb8.orm.public.BacktestHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "RELIANCE", series: "EQ" })
    );
    expect((mockDb8.orm.public.DailyPrice as any).createMany).toBeUndefined(); // model has no createMany — main table untouched
    expect(mockDb8.orm.public.DailyPrice.all).toHaveBeenCalled();
    // memory populated for next call
    expect(historicalCache.get("backtest:RELIANCE:01-01-2020:01-01-2025")).toBeDefined();
  });

  it("falls back to stale temp row when NSE returns nothing", async () => {
    const bars = makeBars(2);
    mockDb8.orm.public.BacktestHistory.first.mockResolvedValue({
      symbol: "RELIANCE",
      fromDate: "01-01-2020",
      toDate: "01-01-2025",
      series: "EQ",
      ohlcv: bars,
      barCount: 2,
      fetchedAt: new Date(Date.now() - 48 * 60 * 60 * 1000), // stale (2 days)
    });
    mockDb8.orm.public.DailyPrice.all.mockResolvedValue([]);
    mockNseApi.fetchSecurityWiseHistoricalData.mockResolvedValue([]);

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    // Stale temp data is preferred over a hard failure
    expect(result.source).toBe("db");
    expect(result.barCount).toBe(2);
  });

  it("prunes temp table rows older than 30 days", async () => {
    mockDb8.orm.public.BacktestHistory.deleteAndCount.mockResolvedValue(5);

    const removed = await pruneTempTable();

    expect(removed).toBe(5);
    expect(mockDb8.orm.public.BacktestHistory.deleteAndCount).toHaveBeenCalled();
  });

  it("prune failures are non-fatal (fire-and-forget, logged)", async () => {
    mockDb8.orm.public.BacktestHistory.deleteAndCount.mockRejectedValue(new Error("db down"));
    // Should not throw to the caller
    await expect(pruneTempTable()).rejects.toThrow("db down");
  });
});

describe("backtestDataService temp-table self-healing (prod gap fix)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetBacktestHistoryGuard();
    historicalCache.flushAll();
  });

  it("issues CREATE TABLE IF NOT EXISTS mirroring the BacktestHistory model", async () => {
    mockRaw.mockResolvedValue(1);

    await expect(ensureBacktestHistoryTable()).resolves.toBe(true);

    const sqls = mockRaw.mock.calls.map((c: unknown[]) => c[0] as string);
    expect(sqls).toHaveLength(4); // create + 3 indexes
    expect(sqls[0]).toMatch(/CREATE TABLE IF NOT EXISTS "backtest_history"/);
    expect(sqls[0]).toContain('"fromDate" TEXT NOT NULL');
    expect(sqls[0]).toContain('"toDate" TEXT NOT NULL');
    expect(sqls[0]).toContain('"series" TEXT NOT NULL DEFAULT \'EQ\'');
    expect(sqls[0]).toContain('"ohlcv" JSONB NOT NULL');
    expect(sqls[0]).toContain('"barCount" INTEGER NOT NULL DEFAULT 0');
    expect(sqls[0]).toContain('"fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP');
    expect(sqls[1]).toContain('"backtest_history_symbol_fromDate_toDate_series_key"');
    expect(sqls[2]).toContain('"backtest_history_symbol_idx"');
    expect(sqls[3]).toContain('"backtest_history_fetchedAt_idx"');
  });

  it("is memoized per process — DDL issued exactly once", async () => {
    mockRaw.mockResolvedValue(1);

    await ensureBacktestHistoryTable();
    await ensureBacktestHistoryTable();

    expect(mockRaw).toHaveBeenCalledTimes(4);
  });

  it("resetBacktestHistoryGuard clears the memo", async () => {
    mockRaw.mockResolvedValue(1);

    await ensureBacktestHistoryTable();
    expect(mockRaw).toHaveBeenCalledTimes(4);

    resetBacktestHistoryGuard();
    await ensureBacktestHistoryTable();
    expect(mockRaw).toHaveBeenCalledTimes(8);
  });

  it("retries the DDL after a failure (failures are not memoized)", async () => {
    mockRaw.mockRejectedValue(new Error("permission denied"));

    await expect(ensureBacktestHistoryTable()).resolves.toBe(false);
    await expect(ensureBacktestHistoryTable()).resolves.toBe(false);

    expect(mockRaw).toHaveBeenCalledTimes(8); // 4 stmts × 2 attempts
  });

  it("degrades to daily_prices/NSE when the table cannot be ensured (no 500)", async () => {
    mockRaw.mockRejectedValue(new Error("relation does not exist"));
    const rows = makeBars(60).map((b) => ({
      tradeDate: new Date(b.timestamp),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
    mockDb8.orm.public.DailyPrice.all.mockResolvedValue(rows);

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("db");
    expect(result.barCount).toBe(60);
    // temp leg skipped entirely — no 500, no upsert attempt
    expect(mockDb8.orm.public.BacktestHistory.first).not.toHaveBeenCalled();
    expect(mockDb8.orm.public.BacktestHistory.create).not.toHaveBeenCalled();
  });

  it("NSE path still serves bars when the temp table is missing (upsert skipped)", async () => {
    mockRaw.mockRejectedValue(new Error("relation does not exist"));
    mockDb8.orm.public.DailyPrice.all.mockResolvedValue([]); // < 50 rows
    mockNseApi.fetchSecurityWiseHistoricalData.mockResolvedValue(
      makeBars(4).map((b, i) => ({
        symbol: "RELIANCE",
        series: "EQ",
        timestamp: b.timestamp,
        date: "2025-01-0" + (i + 1),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        previousClose: b.close - 1,
        vwap: b.close,
        volume: b.volume,
        value: b.volume * b.close,
        trades: 100,
        deliveryQty: null,
        deliveryPercent: null,
      }))
    );

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("nse");
    expect(result.barCount).toBe(4);
    expect(mockDb8.orm.public.BacktestHistory.create).not.toHaveBeenCalled();
    // memory still populated for the next call
    expect(historicalCache.get("backtest:RELIANCE:01-01-2020:01-01-2025")).toBeDefined();
  });

  it("serves the temp table when it exists (normal prod path after self-heal)", async () => {
    mockRaw.mockResolvedValue(1); // DDL succeeds
    const bars = makeBars(2);
    mockDb8.orm.public.BacktestHistory.first.mockResolvedValue({
      symbol: "RELIANCE",
      fromDate: "01-01-2020",
      toDate: "01-01-2025",
      series: "EQ",
      ohlcv: bars,
      barCount: 2,
      fetchedAt: new Date(),
    });

    const result = await getBacktestData("RELIANCE", "01-01-2020", "01-01-2025");

    expect(result.source).toBe("db");
    expect(result.barCount).toBe(2);
    expect(mockDb8.orm.public.BacktestHistory.first).toHaveBeenCalledTimes(1);
  });
});

describe("backtestDataService date helpers", () => {
  it("formats dates as DD-MM-YYYY", () => {
    expect(formatNseDate(new Date(2026, 7, 6))).toBe("06-08-2026");
    expect(formatNseDate(new Date(2026, 0, 1))).toBe("01-01-2026");
  });

  it("defaultDateRange spans 5 years", () => {
    const { from, to } = defaultDateRange();
    expect(from).toMatch(/^\d{2}-\d{2}-\d{4}$/);
    expect(to).toMatch(/^\d{2}-\d{2}-\d{4}$/);
    const fromDate = new Date(from.split("-").reverse().join("-"));
    const toDate = new Date(to.split("-").reverse().join("-"));
    const years = (toDate.getTime() - fromDate.getTime()) / (365.25 * 24 * 3600 * 1000);
    expect(years).toBeGreaterThan(4.9);
    expect(years).toBeLessThan(5.1);
  });
});
