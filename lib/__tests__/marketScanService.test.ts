/* @jest-environment node */

/**
 * Spec 55 T6 — market scan service orchestration with ALL NSE, backtest-chain
 * and DB access mocked (never touches production).
 */

import type { OHLCV } from "@/lib/screener/technical-analysis";
import {
  CATEGORY_CAP,
  HISTORY_CONCURRENCY,
  historyRange,
  runMarketScan,
} from "@/lib/services/market-scan/service";
import { getBacktestData } from "@/lib/services/backtestDataService";
import { nseFetchSWR } from "@/lib/nse-swr";
import { db8 } from "@/lib/prisma";

jest.mock("@/lib/nse-swr", () => ({ nseFetchSWR: jest.fn() }));
jest.mock("@/lib/services/backtestDataService", () => ({ getBacktestData: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  db8: {
    orm: {
      public: {
        MarketScanSlot: { first: jest.fn(), create: jest.fn(), where: jest.fn() },
        MarketScanItem: { create: jest.fn(), where: jest.fn() },
      },
    },
  },
}));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const slotModel = (db8 as unknown as { orm: { public: Record<string, Record<string, jest.Mock>> } })
  .orm.public.MarketScanSlot;
const itemModel = (db8 as unknown as { orm: { public: Record<string, Record<string, jest.Mock>> } })
  .orm.public.MarketScanItem;
const swr = nseFetchSWR as jest.MockedFunction<typeof nseFetchSWR>;
const backtest = getBacktestData as jest.MockedFunction<typeof getBacktestData>;

// IST 09:30 / 12:30 on Monday 2026-12-14 (not an NSE holiday).
const SLOT_0930 = new Date("2026-12-14T04:00:00Z");
const SLOT_1230 = new Date("2026-12-14T07:00:00Z");

function barsFromCloses(closes: number[]): OHLCV[] {
  return closes.map((close, i) => ({
    timestamp: i,
    open: close,
    high: close * 1.01,
    low: close * 0.99,
    close,
    volume: 10_000,
  }));
}

const risingBars = barsFromCloses(Array.from({ length: 25 }, (_, i) => 100 + i));

function backtestResult(ohlcv: OHLCV[] = risingBars) {
  return {
    ohlcv,
    source: "memory" as const,
    barCount: ohlcv.length,
    rangeStart: new Date(),
    rangeEnd: new Date(),
    fetchedAt: new Date(),
  };
}

let slots: any[];
let items: any[];
let movers: Record<string, any>;

beforeEach(() => {
  jest.clearAllMocks();
  slots = [];
  items = [];
  movers = {};

  slotModel.first.mockImplementation(async (where: any) =>
    slots.find((s) => s.tradingDate === where.tradingDate && s.slot === where.slot) ?? null,
  );
  slotModel.create.mockImplementation(async (data: any) => {
    const row = {
      id: `slot-${slots.length + 1}`,
      status: "running",
      totalCount: 0,
      readyCount: 0,
      reducedCount: 0,
      unavailableCount: 0,
      durationMs: null,
      error: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    };
    slots.push(row);
    return row;
  });
  slotModel.where.mockImplementation((where: any) => ({
    update: async (data: any) => {
      const row = slots.find((s) => s.id === where.id);
      if (row) Object.assign(row, data);
      return row;
    },
    delete: async () => {},
  }));

  itemModel.create.mockImplementation(async (data: any) => {
    const row = { id: `item-${items.length + 1}`, ...data };
    items.push(row);
    return row;
  });
  itemModel.where.mockImplementation((where: any) => ({
    delete: async () => {
      for (let i = items.length - 1; i >= 0; i--) if (items[i].slotId === where.slotId) items.splice(i, 1);
    },
  }));

  backtest.mockImplementation(async () => backtestResult());
  swr.mockImplementation((async (key: string) => ({
    data: movers[key] ?? { data: [] },
    stale: false,
  })) as any);
});

describe("market scan service", () => {
  it("caps each category and fetches history once per unique symbol", async () => {
    movers["nse:gainers"] = {
      data: Array.from({ length: 25 }, (_, i) => ({ symbol: `G${i + 1}`, ltp: 100 + i, perChange: 1 })),
    };
    movers["nse:most-active"] = {
      data: [
        { symbol: "G1", lastPrice: 100, pChange: 1 },
        { symbol: "G2", lastPrice: 101, pChange: 1 },
        { symbol: "M3", lastPrice: 102, pChange: -1 },
      ],
    };

    const result = await runMarketScan({ now: SLOT_0930 });

    expect(result.skipped).toBe(false);
    expect(items.filter((i) => i.category === "gainers")).toHaveLength(CATEGORY_CAP);
    expect(items.filter((i) => i.category === "most_active")).toHaveLength(3);
    // G1 appears in gainers AND most_active but its bars are fetched once.
    expect(backtest.mock.calls.filter(([symbol]) => symbol === "G1")).toHaveLength(1);
    // 20 capped gainers + M3 from most-active (G1/G2 already fetched).
    expect(backtest).toHaveBeenCalledTimes(21);
  });

  it("is idempotent per trading date and slot", async () => {
    movers["nse:gainers"] = { data: [{ symbol: "G1", ltp: 100, perChange: 1 }] };

    const first = await runMarketScan({ now: SLOT_0930 });
    const second = await runMarketScan({ now: SLOT_0930 });

    expect(first.skipped === false && first.reused).toBe(false);
    expect(second.skipped === false && second.reused).toBe(true);
    expect(slotModel.create).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(1);
  });

  it("skips non-market days without calling NSE", async () => {
    const result = await runMarketScan({ now: new Date("2026-12-12T04:00:00Z") }); // Saturday

    expect(result).toEqual({ skipped: true, reason: "not_a_market_day" });
    expect(swr).not.toHaveBeenCalled();
    expect(backtest).not.toHaveBeenCalled();
  });

  it("bounds history concurrency", async () => {
    movers["nse:gainers"] = {
      data: Array.from({ length: 12 }, (_, i) => ({ symbol: `B${i + 1}`, ltp: 100, perChange: 1 })),
    };
    let active = 0;
    let maxActive = 0;
    backtest.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      return backtestResult();
    });

    await runMarketScan({ now: SLOT_0930 });

    expect(maxActive).toBeLessThanOrEqual(HISTORY_CONCURRENCY);
    expect(maxActive).toBeGreaterThan(1);
  });

  it("reuses the same history window across slots so the 24h chain cache hits", async () => {
    movers["nse:gainers"] = {
      data: Array.from({ length: 5 }, (_, i) => ({ symbol: `C${i + 1}`, ltp: 100, perChange: 1 })),
    };
    expect(historyRange("2026-12-14")).toEqual(historyRange("2026-12-14"));

    const cache = new Map<string, OHLCV[]>();
    let chainMisses = 0;
    backtest.mockImplementation(async (symbol: string, from?: string, to?: string) => {
      const key = `${symbol}:${from}:${to}`;
      if (!cache.has(key)) {
        chainMisses++;
        cache.set(key, risingBars);
      }
      return backtestResult(cache.get(key));
    });

    await runMarketScan({ now: SLOT_0930 });
    const missesAfterFirstSlot = chainMisses;
    await runMarketScan({ now: SLOT_1230 });

    expect(missesAfterFirstSlot).toBe(5);
    expect(chainMisses).toBe(missesAfterFirstSlot); // 12:30 slot reuses the 09:30 bars
  });

  it("persists SELL levels for losers and marks reduced/unavailable honestly", async () => {
    movers["nse:losers"] = {
      data: [
        { symbol: "L1", ltp: 100, perChange: 4 }, // positive day, still a loser row
        { symbol: "L2", ltp: 50, perChange: -2 },
        { symbol: "L3", ltp: 0, perChange: -5 },
      ],
    };
    backtest.mockImplementation(async (symbol: string) => {
      if (symbol === "L1") return backtestResult(risingBars);
      if (symbol === "L2") throw new Error("NSE unavailable");
      return backtestResult([]);
    });

    await runMarketScan({ now: SLOT_0930 });

    const bySymbol = new Map(items.map((i) => [i.symbol, i]));
    const l1 = bySymbol.get("L1");
    expect(l1.recommendation).toBe("SELL");
    expect(l1.predictionStatus).toBe("ready");
    expect(l1.stopLoss).toBeGreaterThan(100);
    expect(l1.targetPrice).toBeLessThan(100);

    // No bars but a live quote → reduced, never an unlabeled target.
    expect(bySymbol.get("L2").predictionStatus).toBe("reduced");
    expect(bySymbol.get("L2").targetPrice).not.toBeNull();

    // No bars and no quote (ltp 0) → unavailable.
    expect(bySymbol.get("L3").predictionStatus).toBe("unavailable");
    expect(bySymbol.get("L3").targetPrice).toBeNull();
  });
});
