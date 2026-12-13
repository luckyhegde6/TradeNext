// lib/__tests__/decision-engine-tuning-consumers.test.ts
// Spec 54 T3: pure consumers read the runtime snapshot when a scope is given
// and stay byte-identical to the static defaults when it is omitted.

jest.mock("@/lib/services/decision-engine-tuning/runtimeConfig", () => ({
  getRuntimeParam: jest.fn(),
}));

import { getRuntimeParam } from "@/lib/services/decision-engine-tuning/runtimeConfig";
import {
  DIRECTION_DEFAULTS,
  evaluateRecommendationLevels,
  getDirectionDefaults,
} from "@/lib/services/recommendationLevelEvaluator";
import {
  FALLBACK_MAX_CONFIDENCE,
  FALLBACK_MIN_CONFIDENCE,
  calculateFallbackRecommendation,
  calculateFallbackSwingAnalysis,
} from "@/lib/services/ai/fallbackAnalysis";

const runtime = getRuntimeParam as jest.Mock;
const tuned: Record<string, number> = {};

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(tuned)) delete tuned[key];
  runtime.mockImplementation(
    (key: string, scope: string, fallback: number) => tuned[`${scope}:${key}`] ?? fallback,
  );
});

const dailyStock = {
  symbol: "TCS",
  price: 100,
  change: 2,
  changePercent: 0,
  volume: 1000,
  screenerNames: ["momentum"],
  momentum20: 0,
  volatility20: 5,
};

const swingStock = {
  symbol: "TCS",
  price: 100,
  changePercent: 0,
  volume: 1000,
  screenerNames: ["momentum"],
  families: ["momentum"],
  momentum10: 0,
  momentum20: 0,
  volatility20: 5,
  distanceFrom20dHigh: null,
};

describe("evaluateRecommendationLevels runtime scope", () => {
  it("without scope is byte-identical to the static defaults", () => {
    const res = evaluateRecommendationLevels({
      direction: "SELL",
      price: 279,
      targetPrice: 0,
      stopLoss: 0,
    });

    expect(res).toEqual({
      direction: "SELL",
      targetPrice: Math.round(279 * (1 - DIRECTION_DEFAULTS.SELL.targetPct) * 100) / 100,
      stopLoss: Math.round(279 * (1 + DIRECTION_DEFAULTS.SELL.stopLossPct) * 100) / 100,
      valid: false,
      corrections: [
        `Target missing/0 → default ${Math.round(279 * (1 - DIRECTION_DEFAULTS.SELL.targetPct) * 100) / 100}`,
        `Stop-loss missing/0 → default ${Math.round(279 * (1 + DIRECTION_DEFAULTS.SELL.stopLossPct) * 100) / 100}`,
      ],
    });
    expect(runtime).not.toHaveBeenCalled();
  });

  it("with scope uses the tuned target/stop percentages", () => {
    tuned["daily:DIRECTION_DEFAULT_TARGET_PCT"] = 20;
    tuned["daily:DIRECTION_DEFAULT_STOP_LOSS_PCT"] = 10;

    const res = evaluateRecommendationLevels({
      direction: "BUY",
      price: 100,
      targetPrice: 0,
      stopLoss: 0,
      scope: "daily",
    });

    expect(res.targetPrice).toBe(120);
    expect(res.stopLoss).toBe(90);
  });

  it("never crosses scopes", () => {
    tuned["daily:DIRECTION_DEFAULT_TARGET_PCT"] = 20;
    tuned["swing:DIRECTION_DEFAULT_TARGET_PCT"] = 8;

    expect(getDirectionDefaults("BUY", "daily").targetPct).toBe(0.2);
    expect(getDirectionDefaults("BUY", "swing").targetPct).toBe(0.08);
    expect(getDirectionDefaults("BUY")).toEqual(DIRECTION_DEFAULTS.BUY);
  });

  it("keeps the static HOLD band even with a scope", () => {
    tuned["daily:DIRECTION_DEFAULT_TARGET_PCT"] = 20;

    expect(getDirectionDefaults("HOLD", "daily")).toEqual(DIRECTION_DEFAULTS.HOLD);
  });
});

describe("fallback confidence runtime scope", () => {
  it("without scope keeps the static band", () => {
    const rec = calculateFallbackRecommendation(dailyStock);

    expect(rec.confidence).toBeGreaterThanOrEqual(FALLBACK_MIN_CONFIDENCE);
    expect(rec.confidence).toBeLessThanOrEqual(FALLBACK_MAX_CONFIDENCE);
    expect(runtime).not.toHaveBeenCalled();
  });

  it("daily respects a tuned minimum", () => {
    tuned["daily:FALLBACK_MIN_CONFIDENCE"] = 50;

    const rec = calculateFallbackRecommendation(dailyStock, "daily");

    expect(rec.confidence).toBeGreaterThanOrEqual(50);
  });

  it("daily respects a tuned maximum", () => {
    tuned["daily:FALLBACK_MAX_CONFIDENCE"] = 45;

    const rec = calculateFallbackRecommendation(
      { ...dailyStock, changePercent: 8, momentum20: 30 },
      "daily",
    );

    expect(rec.confidence).toBeLessThanOrEqual(45);
  });

  it("swing reads only the swing scope", () => {
    tuned["daily:FALLBACK_MIN_CONFIDENCE"] = 90;
    tuned["swing:FALLBACK_MIN_CONFIDENCE"] = 60;

    const analysis = calculateFallbackSwingAnalysis(swingStock, "swing");

    expect(analysis.confidence).toBeGreaterThanOrEqual(60);
    expect(analysis.confidence).toBeLessThan(90);
  });

  it("falls back to the static band when the tuned pair is inverted", () => {
    tuned["daily:FALLBACK_MIN_CONFIDENCE"] = 90;
    tuned["daily:FALLBACK_MAX_CONFIDENCE"] = 50;

    const rec = calculateFallbackRecommendation(dailyStock, "daily");

    expect(rec.confidence).toBeGreaterThanOrEqual(FALLBACK_MIN_CONFIDENCE);
    expect(rec.confidence).toBeLessThanOrEqual(FALLBACK_MAX_CONFIDENCE);
  });
});
