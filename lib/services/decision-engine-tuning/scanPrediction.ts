// lib/services/decision-engine-tuning/scanPrediction.ts
//
// Spec 56 increment 2: prediction targets for the Decision Engine scan workflow.
//
// Reuses the Spec 55 scan prediction path (`calculateFallbackRecommendation` +
// `evaluateRecommendationLevels`, analysisMode "Prediction Targets") and the
// bounded backtest data chain (max 4 concurrent fetches, max 50 symbols per
// request). No AI call and no fabricated target: `unavailable` carries null
// levels, `reduced` is a quote-range proxy capped at 50 confidence, `ready`
// requires 20 daily bars.

import type { OHLCV } from "@/lib/screener/technical-analysis";
import {
  calculateFallbackRecommendation,
  ANALYSIS_MODE_PREDICTION,
  FALLBACK_MAX_CONFIDENCE,
  FALLBACK_MIN_CONFIDENCE,
  type AnalysisMode,
} from "@/lib/services/ai/fallbackAnalysis";
import { evaluateRecommendationLevels } from "@/lib/services/recommendationLevelEvaluator";
import {
  closesFromBars,
  computeScanIndicators,
  READY_MIN_BARS,
  REDUCED_MAX_CONFIDENCE,
  sellLevels,
} from "@/lib/services/market-scan/predictions";
import { getBacktestData } from "@/lib/services/backtestDataService";
import logger from "@/lib/logger";

/** Per-request symbol cap for predict/publish. */
export const MAX_PREDICT_SYMBOLS = 50;
/** Bounded history-fetch concurrency. */
export const PREDICT_CONCURRENCY = 4;
/** Calendar days of history requested so 20 trading bars are always inside. */
export const HISTORY_WINDOW_DAYS = 60;

export type ScanPredictionStatus = "ready" | "reduced" | "unavailable";

/** One symbol's labeled prediction (persisted under ChartinkScreenerResult.raw). */
export interface ScanPredictionResult {
  status: ScanPredictionStatus;
  recommendation: "BUY" | "SELL" | null;
  targetPrice: number | null;
  stopLoss: number | null;
  confidence: number | null;
  analysisMode: AnalysisMode;
  /** Reference price the levels were anchored to. */
  price: number | null;
  reason?: string;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function positive(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Bearish engines publish SELL (downside target, stop above entry):
 * ENGINE_SWING_SELL and ENGINE_INTRADAY_SHORT.
 */
export function isBearishEngine(engineName: string): boolean {
  return /SELL|SHORT/i.test(engineName);
}

export interface ScanPredictInput {
  symbol: string;
  engineName: string;
  ltp: number | null;
  pChange: number | null;
  bars: OHLCV[];
}

/** Build the labeled prediction for one scan row. Pure (no I/O). */
export function predictScanSymbol(input: ScanPredictInput): ScanPredictionResult {
  const closes = closesFromBars(input.bars ?? []);
  const lastClose = closes.length > 0 ? closes[closes.length - 1] : null;
  const price = positive(input.ltp) ?? positive(lastClose);
  const bearish = isBearishEngine(input.engineName);

  if (price == null) {
    return {
      status: "unavailable",
      recommendation: null,
      targetPrice: null,
      stopLoss: null,
      confidence: null,
      analysisMode: ANALYSIS_MODE_PREDICTION,
      price: null,
      reason: "No quote available",
    };
  }

  const pChange =
    typeof input.pChange === "number" && Number.isFinite(input.pChange) ? input.pChange : 0;
  const { momentum20, volatility20 } = computeScanIndicators(closes);

  if (closes.length >= READY_MIN_BARS) {
    const fallback = calculateFallbackRecommendation({
      symbol: input.symbol,
      price,
      change: 0,
      changePercent: pChange,
      volume: 0,
      screenerNames: [input.engineName],
    });
    const direction: "BUY" | "SELL" = bearish || fallback.recommendation === "SELL" ? "SELL" : "BUY";
    const levels =
      direction === "SELL"
        ? sellLevels(price, volatility20)
        : evaluateRecommendationLevels({
            direction: "BUY",
            price,
            targetPrice: fallback.targetPrice,
            stopLoss: fallback.stopLoss,
          });
    return {
      status: "ready",
      recommendation: direction,
      targetPrice: levels.targetPrice,
      stopLoss: levels.stopLoss,
      confidence: clamp(
        Math.round(fallback.confidence),
        FALLBACK_MIN_CONFIDENCE,
        FALLBACK_MAX_CONFIDENCE,
      ),
      analysisMode: ANALYSIS_MODE_PREDICTION,
      price,
    };
  }

  // Reduced: quote-only proxy (from today's move), capped confidence.
  const rangePct = clamp(Math.abs(pChange) * 2, 1, 15);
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
    price,
    reason: "Insufficient 20d history - quote-range proxy with capped confidence",
  };
}

/** DD-MM-YYYY (UTC components, the NSE historical API format). */
function nseDate(d: Date): string {
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${d.getUTCFullYear()}`;
}

/** Stable history window ending at `now`. */
export function historyRange(now: Date = new Date()): { from: string; to: string } {
  return {
    from: nseDate(new Date(now.getTime() - HISTORY_WINDOW_DAYS * 86_400_000)),
    to: nseDate(now),
  };
}

/**
 * Resolve daily bars through the backtest data chain with bounded concurrency
 * (max 4) and the per-request symbol cap (max 50). One failing symbol degrades
 * to no bars instead of aborting the request.
 */
export async function fetchBarsForSymbols(
  symbols: string[],
  now: Date = new Date(),
): Promise<Map<string, OHLCV[]>> {
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(
    0,
    MAX_PREDICT_SYMBOLS,
  );
  const { from, to } = historyRange(now);
  const bars = new Map<string, OHLCV[]>();

  for (let i = 0; i < unique.length; i += PREDICT_CONCURRENCY) {
    const chunk = unique.slice(i, i + PREDICT_CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (symbol) => {
        try {
          const result = await getBacktestData(symbol, from, to);
          return [symbol, result.ohlcv] as const;
        } catch (e) {
          logger.warn({
            msg: "[ScanWorkflow] history unavailable",
            symbol,
            error: e instanceof Error ? e.message : String(e),
          });
          return [symbol, [] as OHLCV[]] as const;
        }
      }),
    );
    for (const [symbol, ohlcv] of results) bars.set(symbol, ohlcv);
  }
  return bars;
}
