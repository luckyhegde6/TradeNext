/* @jest-environment node */

/**
 * Spec 55 T6 — pure prediction honesty ladder for the market scan:
 * ready (20d bars) | reduced (quote proxy, capped) | unavailable (no quote).
 */

import type { OHLCV } from "@/lib/screener/technical-analysis";
import {
  predictFromBars,
  REDUCED_MAX_CONFIDENCE,
  READY_MIN_BARS,
} from "@/lib/services/market-scan/predictions";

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

const risingCloses = Array.from({ length: 25 }, (_, i) => 100 + i);
const risingBars = barsFromCloses(risingCloses);

describe("market-scan predictions", () => {
  it("returns a ready BUY prediction from 20d bars", () => {
    const p = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: 120,
      pChange: 3,
      bars: risingBars,
    });

    expect(p.status).toBe("ready");
    expect(p.analysisMode).toBe("Prediction Targets");
    expect(p.recommendation).toBe("BUY");
    expect(p.targetPrice).toBeGreaterThan(120);
    expect(p.stopLoss).toBeLessThan(120);
    expect(p.confidence).toBeLessThanOrEqual(65);
  });

  it("forces losers to SELL with the stop above entry even on a positive day", () => {
    const p = predictFromBars({
      symbol: "ABC",
      category: "losers",
      ltp: 120,
      pChange: 5, // positive would normally infer BUY
      bars: risingBars,
    });

    expect(p.status).toBe("ready");
    expect(p.recommendation).toBe("SELL");
    expect(p.targetPrice).toBeLessThan(120);
    expect(p.stopLoss).toBeGreaterThan(120);
  });

  it("falls back to a reduced quote proxy with capped confidence when bars are missing", () => {
    const p = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: 100,
      pChange: 2,
      bars: [],
      quote: { dayHigh: 105, dayLow: 95 },
    });

    expect(p.status).toBe("reduced");
    expect(p.recommendation).toBe("BUY");
    expect(p.targetPrice).toBeGreaterThan(100);
    expect(p.stopLoss).toBeLessThan(100);
    expect(p.confidence).toBeLessThanOrEqual(REDUCED_MAX_CONFIDENCE);
    expect(p.reason).toMatch(/proxy/i);
  });

  it("prefers the 52-week range over the day range for the reduced proxy", () => {
    const calm = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: 100,
      pChange: 1,
      bars: [],
      quote: { dayHigh: 100.5, dayLow: 99.5, yearHigh: 200, yearLow: 100 },
    });
    const quiet = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: 100,
      pChange: 1,
      bars: [],
      quote: { dayHigh: 101, dayLow: 99 },
    });

    expect(calm.status).toBe("reduced");
    expect(quiet.status).toBe("reduced");
    expect(calm.confidence).toBeGreaterThan(quiet.confidence);
  });

  it("marks a row unavailable only when there is no quote and no bar close", () => {
    const p = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: null,
      pChange: null,
      bars: [],
    });

    expect(p.status).toBe("unavailable");
    expect(p.targetPrice).toBeNull();
    expect(p.stopLoss).toBeNull();
    expect(p.confidence).toBeNull();
  });

  it("uses the latest bar close as the quote when ltp is missing", () => {
    const p = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: null,
      pChange: 1,
      bars: risingBars,
    });

    expect(p.status).toBe("ready");
    expect(p.targetPrice).not.toBeNull();
    expect(p.stopLoss).not.toBeNull();
  });

  it("needs at least READY_MIN_BARS bars to be ready", () => {
    const short = barsFromCloses(risingCloses.slice(0, READY_MIN_BARS - 1));
    const p = predictFromBars({
      symbol: "ABC",
      category: "gainers",
      ltp: 120,
      pChange: 3,
      bars: short,
    });

    expect(p.status).toBe("reduced");
  });
});
