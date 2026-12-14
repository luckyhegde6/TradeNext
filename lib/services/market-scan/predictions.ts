// lib/services/market-scan/predictions.ts
//
// Spec 55 scan predictions: reuse the existing technical prediction path
// (`calculateFallbackRecommendation` + `evaluateRecommendationLevels`) with
// `analysisMode="Prediction Targets"`. No AI call.
//
// Honesty ladder (Spec 55 OQ 9):
//   ready      20d bars available → full prediction
//   reduced    bars missing but a live quote exists → quote-range proxy with
//              capped confidence (never an unlabeled target)
//   unavailable even the quote is missing

import type { OHLCV } from "@/lib/screener/technical-analysis";
import {
  calculateFallbackRecommendation,
  ANALYSIS_MODE_PREDICTION,
  FALLBACK_MAX_CONFIDENCE,
  FALLBACK_MIN_CONFIDENCE,
} from "@/lib/services/ai/fallbackAnalysis";
import { evaluateRecommendationLevels } from "@/lib/services/recommendationLevelEvaluator";
import type { QuoteProxy, ScanCategory, ScanPrediction } from "./types";

/** Minimum bars for a full (ready) prediction. */
export const READY_MIN_BARS = 20;
/** Reduced proxy confidence never exceeds this (below every ready floor). */
export const REDUCED_MAX_CONFIDENCE = 50;

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function positive(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

/** Chronological closes from OHLCV bars (drops malformed rows). */
export function closesFromBars(bars: OHLCV[]): number[] {
  return bars
    .map((b) => Number(b.close))
    .filter((c) => Number.isFinite(c) && c > 0);
}

/**
 * Momentum/volatility from a close series.
 * Mirrors `computeIndicatorsFromSeries` in swingRecommendationService (kept
 * local so the scan does not load the whole swing pipeline).
 */
export function computeScanIndicators(closes: number[]): {
  momentum20: number | null;
  volatility20: number | null;
} {
  if (closes.length < 2) return { momentum20: null, volatility20: null };

  const last = closes[closes.length - 1];
  const prev20 = closes[closes.length - 20];
  const momentum20 =
    closes.length >= 20 && prev20 > 0 ? ((last - prev20) / prev20) * 100 : null;

  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    if (prev > 0) returns.push((closes[i] - prev) / prev);
  }
  let volatility20: number | null = null;
  if (returns.length > 0) {
    const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
    const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / returns.length;
    const vol = Math.sqrt(variance) * 100;
    if (Number.isFinite(vol)) volatility20 = vol;
  }
  return { momentum20, volatility20 };
}

/** 52-week range (preferred) or day range as a percentage volatility proxy. */
function quoteRangePct(quote?: QuoteProxy | null): number | null {
  if (!quote) return null;
  const yearHigh = positive(quote.yearHigh);
  const yearLow = positive(quote.yearLow);
  if (yearHigh != null && yearLow != null && yearHigh > yearLow) {
    return clamp(((yearHigh - yearLow) / yearHigh) * 100, 1, 30);
  }
  const dayHigh = positive(quote.dayHigh);
  const dayLow = positive(quote.dayLow);
  if (dayHigh != null && dayLow != null && dayHigh > dayLow) {
    return clamp(((dayHigh - dayLow) / dayLow) * 100, 1, 30);
  }
  return null;
}

/**
 * SELL levels sized by volatility: target below entry, stop ABOVE entry.
 * `evaluateRecommendationLevels` enforces stop > price > target for SELL.
 */
export function sellLevels(
  price: number,
  volatility20: number | null,
): { targetPrice: number; stopLoss: number } {
  const vol = clamp(volatility20 ?? 5, 2, 25);
  const targetPct = clamp(vol * 0.015, 0.05, 0.15);
  const stopPct = clamp(vol * 0.01, 0.03, 0.08);
  const levels = evaluateRecommendationLevels({
    direction: "SELL",
    price,
    targetPrice: price * (1 - targetPct),
    stopLoss: price * (1 + stopPct),
  });
  return { targetPrice: levels.targetPrice, stopLoss: levels.stopLoss };
}

export interface PredictInput {
  symbol: string;
  category: ScanCategory;
  ltp: number | null;
  pChange: number | null;
  bars: OHLCV[];
  quote?: QuoteProxy | null;
}

/**
 * Build the labeled prediction for one mover row. Pure (no I/O).
 */
export function predictFromBars(input: PredictInput): ScanPrediction {
  const closes = closesFromBars(input.bars ?? []);
  const lastClose = closes.length > 0 ? closes[closes.length - 1] : null;
  // Quote = live LTP, or the latest bar close when the mover row carries none.
  const price = positive(input.ltp) ?? positive(lastClose);

  if (price == null) {
    return {
      status: "unavailable",
      recommendation: null,
      targetPrice: null,
      stopLoss: null,
      confidence: null,
      analysisMode: ANALYSIS_MODE_PREDICTION,
      reason: "No quote available",
    };
  }

  const pChange = typeof input.pChange === "number" && Number.isFinite(input.pChange) ? input.pChange : 0;
  const { momentum20, volatility20 } = computeScanIndicators(closes);

  if (closes.length >= READY_MIN_BARS) {
    const fallback = calculateFallbackRecommendation({
      symbol: input.symbol,
      price,
      change: 0,
      changePercent: pChange,
      volume: 0,
      screenerNames: [input.category],
      momentum20,
      volatility20,
    });
    // Losers always publish SELL (Spec 55 OQ 8).
    const bearish = input.category === "losers" || fallback.recommendation === "SELL";
    const levels = bearish
      ? sellLevels(price, volatility20)
      : evaluateRecommendationLevels({
          direction: "BUY",
          price,
          targetPrice: fallback.targetPrice,
          stopLoss: fallback.stopLoss,
        });
    return {
      status: "ready",
      recommendation: bearish ? "SELL" : "BUY",
      targetPrice: levels.targetPrice,
      stopLoss: levels.stopLoss,
      confidence: clamp(
        Math.round(fallback.confidence),
        FALLBACK_MIN_CONFIDENCE,
        FALLBACK_MAX_CONFIDENCE,
      ),
      analysisMode: ANALYSIS_MODE_PREDICTION,
    };
  }

  // Reduced: quote-only proxy (day range / 52-week range), capped confidence.
  const rangePct = quoteRangePct(input.quote) ?? clamp(Math.abs(pChange) * 2, 1, 15);
  const bearish = input.category === "losers" || pChange < 0;
  const targetPct = clamp((rangePct / 100) * 0.5, 0.03, 0.12);
  const stopPct = clamp((rangePct / 100) * 0.3, 0.02, 0.08);
  const levels = evaluateRecommendationLevels({
    direction: bearish ? "SELL" : "BUY",
    price,
    targetPrice: price * (1 + (bearish ? -targetPct : targetPct)),
    stopLoss: price * (1 - (bearish ? -stopPct : stopPct)),
  });
  return {
    status: "reduced",
    recommendation: bearish ? "SELL" : "BUY",
    targetPrice: levels.targetPrice,
    stopLoss: levels.stopLoss,
    confidence: clamp(Math.round(40 + Math.min(rangePct, 10)), 35, REDUCED_MAX_CONFIDENCE),
    analysisMode: ANALYSIS_MODE_PREDICTION,
    reason: "Insufficient 20d history - quote-range proxy with capped confidence",
  };
}
