// lib/services/market-scan/types.ts
// Shared types for the Spec 55 NSE market scan (3 slots/day, 6 mover categories).

import type { AnalysisMode } from "@/lib/services/ai/fallbackAnalysis";

/** The six approved mover categories (Spec 55 OQ 2). */
export const SCAN_CATEGORIES = [
  "most_active",
  "gainers",
  "losers",
  "volume_gainers",
  "price_band",
  "week52_high",
] as const;

export type ScanCategory = (typeof SCAN_CATEGORIES)[number];

/** IST intraday slots, matching the `0 4,7,10 * * 1-5` UTC cron. */
export const SLOT_NAMES = ["09:30", "12:30", "15:30"] as const;

export type SlotName = (typeof SLOT_NAMES)[number];

/**
 * Prediction honesty label: `ready` = 20d bars available, `reduced` = live
 * quote proxy only (capped confidence), `unavailable` = no quote at all.
 */
export type PredictionStatus = "ready" | "reduced" | "unavailable";

/** Optional quote fields used for the reduced (bars-missing) proxy. */
export interface QuoteProxy {
  dayHigh?: number | null;
  dayLow?: number | null;
  yearHigh?: number | null;
  yearLow?: number | null;
  previousClose?: number | null;
}

/** One mover row as returned by a category source. */
export interface ScanMover {
  symbol: string;
  companyName?: string | null;
  ltp: number | null;
  pChange: number | null;
  quote?: QuoteProxy | null;
}

/** One category's capped mover list. */
export interface ScanCategoryRows {
  category: ScanCategory;
  rows: ScanMover[];
  error?: string;
}

/** Prediction attached to every scan item (analysisMode is always Prediction Targets at runtime). */
export interface ScanPrediction {
  status: PredictionStatus;
  recommendation: "BUY" | "SELL" | null;
  targetPrice: number | null;
  stopLoss: number | null;
  confidence: number | null;
  analysisMode: AnalysisMode;
  reason?: string;
}

/** Result of one scan run. */
export type MarketScanRunResult =
  | {
      skipped: true;
      reason: "not_a_market_day" | "market_closed";
    }
  | {
      skipped: false;
      slotId: string;
      tradingDate: string;
      slot: SlotName;
      status: "ok" | "partial" | "failed";
      totalCount: number;
      readyCount: number;
      reducedCount: number;
      unavailableCount: number;
      durationMs: number;
      /** True when a completed slot for the same date/slot was reused (idempotent). */
      reused: boolean;
    };
