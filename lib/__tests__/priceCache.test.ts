// lib/__tests__/priceCache.test.ts
//
// Unit coverage for DailyPriceAccumulator flush:
// per-chunk cache retention on failure, reference-safe removal on success,
// generated INSERT + bound params. dynamicRawExecute + logger are mocked.

jest.mock("@/lib/db-raw", () => ({
  __esModule: true,
  dynamicRawExecute: jest.fn(),
}));

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

import { cacheDailyPrice, flushDailyPricesToDb, getDailyPriceCacheStatus } from "@/lib/services/priceCache";

const { dynamicRawExecute } = require("@/lib/db-raw") as { dynamicRawExecute: jest.Mock };

const PRICE = { open: 1, high: 1, low: 1, close: 1, volume: 1 };
const TRADE_DATE = new Date("2024-01-02");

function pricesMap(): Map<string, { close: number }> {
  return (globalThis as any).__dailyPriceState.prices;
}

beforeEach(() => {
  jest.clearAllMocks();
  (globalThis as any).__dailyPriceState.prices.clear();
  (globalThis as any).__dailyPriceState.dayKey = "";
});

describe("flushDailyPricesToDb", () => {
  it("flushes a cached symbol with generated INSERT + bound params and removes it on success", async () => {
    cacheDailyPrice("RELIANCE", PRICE, TRADE_DATE);
    dynamicRawExecute.mockResolvedValueOnce(1);

    const result = await flushDailyPricesToDb();

    expect(result).toEqual({ rows: 1, errors: 0 });
    expect(dynamicRawExecute).toHaveBeenCalledTimes(1);

    const [sql, params] = dynamicRawExecute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("INSERT INTO daily_prices");
    expect(sql).toContain("ON CONFLICT");
    expect(params).toEqual(["RELIANCE", "2024-01-02", 1, 1, 1, 1, 1]);
    expect(pricesMap().has("RELIANCE")).toBe(false);
  });

  it("retains the cached symbol when dynamicRawExecute rejects; retry flushes it and clears it", async () => {
    cacheDailyPrice("RELIANCE", PRICE, TRADE_DATE);

    dynamicRawExecute.mockRejectedValueOnce(new Error("db down"));
    const first = await flushDailyPricesToDb();

    expect(first).toEqual({ rows: 0, errors: 1 });
    expect(pricesMap().has("RELIANCE")).toBe(true);

    dynamicRawExecute.mockResolvedValueOnce(1);
    const second = await flushDailyPricesToDb();

    expect(second).toEqual({ rows: 1, errors: 0 });
    expect(pricesMap().has("RELIANCE")).toBe(false);
  });

  it("retains failed chunks when dayKey reset runs on a new IST day", async () => {
    (globalThis as any).__dailyPriceState.dayKey = "2000-01-01";
    cacheDailyPrice("RELIANCE", PRICE, new Date());
    dynamicRawExecute.mockRejectedValueOnce(new Error("db down"));

    const first = await flushDailyPricesToDb();

    expect(first).toEqual({ rows: 0, errors: 1 });
    expect(getDailyPriceCacheStatus().cachedSymbols).toBe(1);

    dynamicRawExecute.mockResolvedValueOnce(1);
    const second = await flushDailyPricesToDb();

    expect(second).toEqual({ rows: 1, errors: 0 });
    expect(getDailyPriceCacheStatus().cachedSymbols).toBe(0);
  });

  it("multi-chunk: first chunk resolves + second rejects -> rows=200 errors=1, one symbol retained", async () => {
    for (let i = 0; i < 201; i++) {
      cacheDailyPrice(`SYM${String(i).padStart(3, "0")}`, PRICE, TRADE_DATE);
    }

    dynamicRawExecute
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error("chunk 2 failed"));

    const result = await flushDailyPricesToDb();

    expect(result).toEqual({ rows: 200, errors: 1 });
    expect(dynamicRawExecute).toHaveBeenCalledTimes(2);
    expect(pricesMap().size).toBe(1);
  });

  it("concurrently re-cached replacement for the same symbol remains cached after chunk success", async () => {
    let resolveQuery!: (value: number) => void;
    dynamicRawExecute.mockImplementationOnce(
      () => new Promise<number>((resolve) => { resolveQuery = resolve; }),
    );

    cacheDailyPrice("RELIANCE", PRICE, TRADE_DATE);

    const flushPromise = flushDailyPricesToDb();

    // concurrently re-cache the same symbol while its chunk is in flight
    cacheDailyPrice(
      "RELIANCE",
      { open: 2, high: 2, low: 2, close: 2, volume: 2 },
      TRADE_DATE,
    );

    resolveQuery(1);

    const result = await flushPromise;

    expect(result).toEqual({ rows: 1, errors: 0 });
    const current = pricesMap().get("RELIANCE");
    expect(current).toBeDefined();
    expect(current!.close).toBe(2);
  });
});
