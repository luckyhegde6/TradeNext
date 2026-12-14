// Spec 56: pure prediction helpers for the Decision Engine scan workflow.
// `predictScanSymbol` has no I/O; the backtest chain is mocked only so the
// module graph stays light (fetch helpers are covered by the route test).

jest.mock("@/lib/services/backtestDataService", () => ({ getBacktestData: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  fetchBarsForSymbols,
  historyRange,
  isBearishEngine,
  predictScanSymbol,
} from "@/lib/services/decision-engine-tuning/scanPrediction";
import { getBacktestData } from "@/lib/services/backtestDataService";
import type { OHLCV } from "@/lib/screener/technical-analysis";

function dailyBars(n = 20, close = (i: number) => 100 + i): OHLCV[] {
  return Array.from({ length: n }, (_, i) => ({
    timestamp: Date.UTC(2026, 10, 1) + i * 86_400_000,
    open: close(i) - 1,
    high: close(i) + 1,
    low: close(i) - 2,
    close: close(i),
    volume: 1000,
  }));
}

describe("isBearishEngine", () => {
  it("treats the SELL and SHORT engines as bearish", () => {
    expect(isBearishEngine("ENGINE_SWING_SELL")).toBe(true);
    expect(isBearishEngine("ENGINE_INTRADAY_SHORT")).toBe(true);
    expect(isBearishEngine("ENGINE_SWING_BUY")).toBe(false);
    expect(isBearishEngine("ENGINE_BTST_BUY")).toBe(false);
  });
});

describe("predictScanSymbol", () => {
  it("returns a ready BUY with target above and stop below the entry", () => {
    const result = predictScanSymbol({
      symbol: "TCS",
      engineName: "ENGINE_SWING_BUY",
      ltp: 120,
      pChange: 1.2,
      bars: dailyBars(),
    });
    expect(result.status).toBe("ready");
    expect(result.recommendation).toBe("BUY");
    expect(result.targetPrice).toBeGreaterThan(120);
    expect(result.stopLoss).toBeLessThan(120);
    expect(result.confidence).toBeGreaterThanOrEqual(40);
    expect(result.confidence).toBeLessThanOrEqual(65);
    expect(result.analysisMode).toBe("Prediction Targets");
  });

  it("returns a ready SELL for the SELL engine: downside target, stop above entry", () => {
    const result = predictScanSymbol({
      symbol: "INFY",
      engineName: "ENGINE_SWING_SELL",
      ltp: 1500,
      pChange: -2,
      bars: dailyBars(),
    });
    expect(result.status).toBe("ready");
    expect(result.recommendation).toBe("SELL");
    expect(result.targetPrice).toBeLessThan(1500);
    expect(result.stopLoss).toBeGreaterThan(1500);
  });

  it("uses the last bar close when the row has no quote", () => {
    const result = predictScanSymbol({
      symbol: "BEL",
      engineName: "ENGINE_SWING_BUY",
      ltp: null,
      pChange: null,
      bars: dailyBars(),
    });
    expect(result.status).toBe("ready");
    expect(result.price).toBe(119);
  });

  it("degrades to a reduced quote proxy capped at 50 confidence without 20 bars", () => {
    const result = predictScanSymbol({
      symbol: "BEL",
      engineName: "ENGINE_SWING_BUY",
      ltp: 300,
      pChange: -4,
      bars: dailyBars(5),
    });
    expect(result.status).toBe("reduced");
    expect(result.recommendation).toBe("BUY");
    expect(result.confidence).toBeLessThanOrEqual(50);
    expect(result.targetPrice).not.toBeNull();
    expect(result.stopLoss).not.toBeNull();
    expect(result.reason).toContain("capped confidence");
  });

  it("keeps SELL levels for a reduced bearish prediction", () => {
    const result = predictScanSymbol({
      symbol: "TATAPOWER",
      engineName: "ENGINE_INTRADAY_SHORT",
      ltp: 400,
      pChange: -1,
      bars: [],
    });
    expect(result.status).toBe("reduced");
    expect(result.recommendation).toBe("SELL");
    expect(result.targetPrice).toBeLessThan(400);
    expect(result.stopLoss).toBeGreaterThan(400);
  });

  it("is unavailable with null levels when there is no quote and no bar", () => {
    const result = predictScanSymbol({
      symbol: "NOPE",
      engineName: "ENGINE_SWING_BUY",
      ltp: null,
      pChange: null,
      bars: [],
    });
    expect(result).toMatchObject({
      status: "unavailable",
      recommendation: null,
      targetPrice: null,
      stopLoss: null,
      confidence: null,
      price: null,
    });
  });

  it("never fabricates a target from malformed bars", () => {
    const malformed = [{ timestamp: 0, open: 0, high: 0, low: 0, close: 0, volume: 0 }] as OHLCV[];
    const result = predictScanSymbol({
      symbol: "BAD",
      engineName: "ENGINE_SWING_BUY",
      ltp: null,
      pChange: null,
      bars: malformed,
    });
    expect(result.status).toBe("unavailable");
    expect(result.targetPrice).toBeNull();
  });
});

describe("historyRange", () => {
  it("returns a 60-day DD-MM-YYYY window ending now", () => {
    const range = historyRange(new Date("2026-12-14T00:00:00Z"));
    expect(range.to).toBe("14-12-2026");
    expect(range.from).toBe("15-10-2026");
  });
});

describe("fetchBarsForSymbols", () => {
  it("keeps at most 4 concurrent history fetches and caps at 50 symbols", async () => {
    const backtestMock = getBacktestData as jest.Mock;
    let active = 0;
    let peak = 0;
    const calls: string[] = [];
    backtestMock.mockImplementation(async (symbol: string) => {
      calls.push(symbol);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return { ohlcv: [] };
    });

    const symbols = Array.from({ length: 55 }, (_, i) => `S${i}`);
    const bars = await fetchBarsForSymbols(symbols);

    expect(peak).toBeLessThanOrEqual(4);
    expect(calls).toHaveLength(50);
    expect(bars.size).toBe(50);
  });

  it("degrades one failed symbol to no bars without aborting the request", async () => {
    const backtestMock = getBacktestData as jest.Mock;
    backtestMock.mockImplementation(async (symbol: string) => {
      if (symbol === "BAD") throw new Error("NSE unavailable");
      return { ohlcv: dailyBars() };
    });

    const bars = await fetchBarsForSymbols(["BAD", "TCS"]);
    expect(bars.get("BAD")).toEqual([]);
    expect(bars.get("TCS")).toHaveLength(20);
  });
});
