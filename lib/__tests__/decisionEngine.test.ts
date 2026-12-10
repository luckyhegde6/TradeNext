// lib/__tests__/decisionEngine.test.ts — pure unit tests for the new
// decision engine (IB + PM + swing perspectives, first principles — no network,
// no mocks). Zero IO: indicators and the verdict fusion are pure math.

import {
  sma,
  rsi,
  atr,
  swingRegime,
  runTechnicalAnalysis,
  riskStats,
  positionSizePct,
  fuseVerdict,
} from "@/lib/services/decision";
import { ema } from "@/lib/services/decision/technical";

describe("decision engine pure math", () => {
  test("sma returns the mean of the last N closes", () => {
    expect(sma([10, 20, 30], 2)).toBe(25);
    expect(sma([1], 5)).toBeNull();
  });

  test("rsi on flat prices is neutral (50)", () => {
    const flat = Array.from({ length: 16 }, () => 100);
    expect(rsi(flat)).toBeCloseTo(50, 5);
  });

  test("atr is positive when highs/lows swing", () => {
    const bars = [
      { high: 10, low: 9, close: 9.5 },
      { high: 12, low: 10, close: 11 },
      { high: 11, low: 9.5, close: 10.5 },
    ];
    expect(atr(bars, 2)).toBeGreaterThan(0);
  });

  test("ema seeds with SMA once then iterates subsequent closes", () => {
    // period=3 seed=20; k=0.5; next 30 -> 25; next 40 -> 32.5
    expect(ema([10, 20, 30, 30, 40], 3)).toBeCloseTo(32.5, 5);
    expect(ema([10, 20], 3)).toBeNull();
  });

  test("swingRegime: rising closes = bull", () => {
    expect(swingRegime(Array.from({ length: 55 }, (_, i) => i + 1))).toBe("bull");
  });

  test("runTechnicalAnalysis returns a swing score on a rising series", () => {
    const t = runTechnicalAnalysis(Array.from({ length: 55 }, (_, i) => i + 1));
    expect(t.swingScore).toBeGreaterThanOrEqual(0.5);
  });

  test("runTechnicalAnalysis stays close-only by default and uses full OHLCV for ATR when supplied", () => {
    const closes = Array.from({ length: 55 }, (_, i) => 100 + i);
    expect(runTechnicalAnalysis(closes).atr).toBeNull();

    const bars = closes.map((close, i) => ({ close, high: close + 2 + (i % 3), low: close - 2 - (i % 3) }));
    const withBars = runTechnicalAnalysis(closes, bars);
    expect(withBars.atr).toBeGreaterThan(0);
  });

  test("riskStats: volatility + max drawdown computed", () => {
    const out = riskStats([100, 90, 80, 95]);
    expect(out.volatilityStd).toBeGreaterThan(0);
    expect(out.maxDrawdownPct).toBeGreaterThan(0);
  });

  test("riskStats: no NaN on empty, one-bar, flat, non-positive, or no-loss series", () => {
    const cases = [[], [100], [100, 100, 100], [0, 0, 0], [100, 110, 120], [-1, -2, -3]];
    for (const closes of cases) {
      const out = riskStats(closes);
      expect(Number.isFinite(out.volatilityStd ?? 0)).toBe(true);
      expect(Number.isFinite(out.maxDrawdownPct ?? 0)).toBe(true);
      expect(Number.isFinite(out.sharpeRatio ?? 0)).toBe(true);
      expect(out.maxDrawdownPct ?? 0).toBeGreaterThanOrEqual(0);
    }
  });

  test("positionSizePct stays bounded for typical vol", () => {
    expect(positionSizePct(riskStats([100, 101, 102]))).toBeLessThanOrEqual(1.5);
  });

  test("fuseVerdict", () => {
    expect(fuseVerdict(1, 1, 1)).toBe("BUY");
    expect(fuseVerdict(-1, -1, -1)).toBe("SELL");
    expect(fuseVerdict(null, null, 0)).toBe("HOLD");
  });
});
