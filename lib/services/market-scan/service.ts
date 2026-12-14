// lib/services/market-scan/service.ts
//
// Spec 55 market scan: snapshot the top movers by category, compute a labeled
// prediction per stock, and persist one idempotent slot per trading day/slot.
//
// Runs off-request (worker/cron). NSE access stays server-side and cached via
// `nseFetchSWR`; 20-day bars come from the existing backtest data chain
// (memory → backtest_history → daily_prices → NSE, 24h cached), with bounded
// concurrency and a hard per-slot fetch cap.

import { MARKET_HOLIDAYS, MARKET_TIMINGS } from "@/lib/constants";
import { nseFetchSWR } from "@/lib/nse-swr";
import {
  normalize52WeekHigh,
  normalizeGainers,
  normalizeLosers,
  normalizeMostActive,
  normalizePriceBandHitters,
  normalizeVolumeGainers,
} from "@/lib/nse/normalize";
import type { OHLCV } from "@/lib/screener/technical-analysis";
import { getBacktestData } from "@/lib/services/backtestDataService";
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { predictFromBars } from "./predictions";
import {
  SCAN_CATEGORIES,
  type MarketScanRunResult,
  type ScanCategory,
  type ScanCategoryRows,
  type ScanMover,
  type SlotName,
} from "./types";

/** Max rows persisted per category. */
export const CATEGORY_CAP = 20;
/** Hard cap on history fetches per slot (Spec 55 OQ 9). */
export const MAX_HISTORY_FETCHES = 150;
/** Bounded NSE/backtest concurrency (Spec 55: 3–5). */
export const HISTORY_CONCURRENCY = 4;
/** Calendar days of history requested so 20 trading bars are always inside. */
export const HISTORY_WINDOW_DAYS = 60;

const SWR_OPTIONS = { tier: "hot" as const, ttl: 20, swrTtl: 20 };

// ─── IST / market-day helpers ────────────────────────────────────────────────

/** YYYY-MM-DD in IST. */
export function istDateKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Minutes since midnight in IST. */
export function istMinutes(date: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

/** Weekday + NSE holiday guard for a YYYY-MM-DD date. */
export function isTradingDay(dateKey: string): boolean {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  if (day === 0 || day === 6) return false;
  return !MARKET_HOLIDAYS.includes(dateKey);
}

/** Latest IST slot at or before `date` (09:30 / 12:30 / 15:30). */
export function resolveSlot(date: Date = new Date()): SlotName {
  const minutes = istMinutes(date);
  if (minutes < 12 * 60 + 30) return "09:30";
  if (minutes < 15 * 60 + 30) return "12:30";
  return "15:30";
}

/** DD-MM-YYYY (UTC components, NSE historical API format). */
function toNseDate(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${date.getUTCFullYear()}`;
}

/** Stable per-trading-day window so all three slots share the same cache key. */
export function historyRange(tradingDate: string): { from: string; to: string } {
  const to = new Date(`${tradingDate}T00:00:00Z`);
  const from = new Date(to.getTime() - HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return { from: toNseDate(from), to: toNseDate(to) };
}

// ─── Mover fetching ─────────────────────────────────────────────────────────

/** Cap at CATEGORY_CAP and dedupe symbols inside one category. */
function capRows(rows: ScanMover[]): ScanMover[] {
  const seen = new Set<string>();
  const out: ScanMover[] = [];
  for (const row of rows) {
    const symbol = String(row.symbol ?? "").trim().toUpperCase();
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push({ ...row, symbol });
    if (out.length >= CATEGORY_CAP) break;
  }
  return out;
}

/** Map one NSE source response to mover rows (per category). */
async function fetchCategoryRows(category: ScanCategory): Promise<ScanMover[]> {
  switch (category) {
    case "most_active": {
      const { data } = await nseFetchSWR(
        "nse:most-active",
        "/api/live-analysis-most-active-securities",
        "?index=value",
        SWR_OPTIONS,
      );
      return normalizeMostActive(data).map((r) => ({
        symbol: r.symbol,
        ltp: r.ltp || null,
        pChange: r.pChange ?? null,
        quote: { previousClose: r.previousClose ?? null },
      }));
    }
    case "gainers": {
      const { data } = await nseFetchSWR("nse:gainers", "/api/live-analysis-variations", "?index=gainers", SWR_OPTIONS);
      return normalizeGainers(data).map((r) => ({ symbol: r.symbol, ltp: r.ltp || null, pChange: r.pChange }));
    }
    case "losers": {
      const { data } = await nseFetchSWR("nse:losers", "/api/live-analysis-variations", "?index=losers", SWR_OPTIONS);
      return normalizeLosers(data).map((r) => ({ symbol: r.symbol, ltp: r.ltp || null, pChange: r.pChange }));
    }
    case "volume_gainers": {
      const { data } = await nseFetchSWR("nse:volume-gainers", "/api/live-analysis-volume-gainers", "", SWR_OPTIONS);
      return normalizeVolumeGainers(data).map((r) => ({
        symbol: r.symbol,
        companyName: r.companyName || null,
        ltp: r.ltp || null,
        pChange: r.pChange,
      }));
    }
    case "price_band": {
      const { data } = await nseFetchSWR("nse:price-band-hitters", "/api/live-analysis-price-band-hitter", "", SWR_OPTIONS);
      // "Upper-band hitters" is the approved category (Spec 55 OQ 2).
      return normalizePriceBandHitters(data).upper.map((r) => ({
        symbol: r.symbol,
        ltp: r.ltp || null,
        pChange: r.pChange,
        quote: { dayHigh: r.highPrice, dayLow: r.lowPrice, yearHigh: r.yearHigh, yearLow: r.yearLow },
      }));
    }
    case "week52_high": {
      const [counts, rows] = await Promise.all([
        nseFetchSWR("nse:52-week-high-count", "/api/live-analysis-52weekhighstock", "", SWR_OPTIONS),
        nseFetchSWR("nse:52-week-high-data", "/api/live-analysis-data-52weekhighstock", "", SWR_OPTIONS),
      ]);
      return normalize52WeekHigh(counts.data, rows.data).data.map((r) => ({
        symbol: r.symbol,
        companyName: r.companyName || null,
        ltp: r.ltp || null,
        pChange: r.pChange,
        quote: { yearHigh: r.new52WHL || r.prev52WHL || null },
      }));
    }
  }
}

/** Fetch + cap all six categories; one failing source never kills the slot. */
export async function fetchScanMovers(): Promise<ScanCategoryRows[]> {
  const settled = await Promise.all(
    SCAN_CATEGORIES.map(async (category): Promise<ScanCategoryRows> => {
      try {
        return { category, rows: capRows(await fetchCategoryRows(category)) };
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        logger.warn({ msg: "[MarketScan] category fetch failed", category, error });
        return { category, rows: [], error };
      }
    }),
  );
  return settled;
}

// ─── History + persistence ─────────────────────────────────────────────────

/** Unique symbols across categories, in first-seen order. */
export function uniqueSymbols(categories: ScanCategoryRows[]): string[] {
  const seen = new Set<string>();
  for (const { rows } of categories) {
    for (const row of rows) seen.add(row.symbol);
  }
  return [...seen];
}

/**
 * Fetch 20d bars for the unique symbols with bounded concurrency and the
 * per-slot cap. Failures degrade to no bars (→ reduced/unavailable prediction).
 */
export async function fetchBarsForSymbols(
  symbols: string[],
  tradingDate: string,
): Promise<Map<string, OHLCV[]>> {
  const { from, to } = historyRange(tradingDate);
  const capped = symbols.slice(0, MAX_HISTORY_FETCHES);
  if (symbols.length > capped.length) {
    logger.warn({ msg: "[MarketScan] history fetch cap reached", requested: symbols.length, cap: MAX_HISTORY_FETCHES });
  }

  const bars = new Map<string, OHLCV[]>();
  for (let i = 0; i < capped.length; i += HISTORY_CONCURRENCY) {
    const chunk = capped.slice(i, i + HISTORY_CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (symbol) => {
        try {
          const result = await getBacktestData(symbol, from, to);
          return [symbol, result.ohlcv] as const;
        } catch (e) {
          logger.warn({
            msg: "[MarketScan] history unavailable",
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

interface PersistRowInput {
  symbol: string;
  companyName: string | null;
  category: ScanCategory;
  ltp: number | null;
  pChange: number | null;
  prediction: ReturnType<typeof predictFromBars>;
}

/** Persist items in bounded write chunks; one failed row never aborts the slot. */
async function persistItems(slotId: string, rows: PersistRowInput[]): Promise<void> {
  const WRITE_CONCURRENCY = 10;
  for (let i = 0; i < rows.length; i += WRITE_CONCURRENCY) {
    const chunk = rows.slice(i, i + WRITE_CONCURRENCY);
    await Promise.all(
      chunk.map((row) =>
        db8.orm.public.MarketScanItem.create({
          slotId,
          symbol: row.symbol,
          companyName: row.companyName,
          category: row.category,
          ltp: row.ltp,
          pChange: row.pChange,
          predictionStatus: row.prediction.status,
          recommendation: row.prediction.recommendation,
          targetPrice: row.prediction.targetPrice,
          stopLoss: row.prediction.stopLoss,
          confidence: row.prediction.confidence,
          analysisMode: row.prediction.analysisMode,
        }).catch((e) => {
          logger.warn({
            msg: "[MarketScan] item persist failed",
            symbol: row.symbol,
            category: row.category,
            error: e instanceof Error ? e.message : String(e),
          });
        }),
      ),
    );
  }
}

/**
 * Run one scan slot. Idempotent: a completed slot for the same trading
 * date/slot is reused, never duplicated. Non-trading days are skipped.
 */
export async function runMarketScan(opts: { now?: Date } = {}): Promise<MarketScanRunResult> {
  const now = opts.now ?? new Date();
  const tradingDate = istDateKey(now);

  if (!isTradingDay(tradingDate)) return { skipped: true, reason: "not_a_market_day" };
  const [openHour, openMinute] = MARKET_TIMINGS.start.split(":").map(Number);
  if (istMinutes(now) < openHour * 60 + openMinute) return { skipped: true, reason: "market_closed" };

  const slot = resolveSlot(now);

  const existing = await db8.orm.public.MarketScanSlot.first({ tradingDate, slot });
  if (existing && (existing.status === "ok" || existing.status === "partial")) {
    return {
      skipped: false,
      slotId: existing.id,
      tradingDate,
      slot,
      status: existing.status,
      totalCount: existing.totalCount,
      readyCount: existing.readyCount,
      reducedCount: existing.reducedCount,
      unavailableCount: existing.unavailableCount,
      durationMs: existing.durationMs ?? 0,
      reused: true,
    };
  }

  const startedAt = Date.now();
  const slotRow =
    existing ??
    (await db8.orm.public.MarketScanSlot.create({ tradingDate, slot, status: "running" }));

  if (existing) {
    // Re-run of a failed/running slot: replace its items.
    await db8.orm.public.MarketScanItem.where({ slotId: existing.id }).delete();
    await db8.orm.public.MarketScanSlot.where({ id: existing.id }).update({
      status: "running",
      error: null,
      updatedAt: new Date(),
    });
  }

  try {
    logger.info({ msg: "[MarketScan] slot started", tradingDate, slot, slotId: slotRow.id });

    const categories = await fetchScanMovers();
    const barsBySymbol = await fetchBarsForSymbols(uniqueSymbols(categories), tradingDate);

    const rows: PersistRowInput[] = categories.flatMap(({ category, rows: movers }) =>
      movers.map((mover) => ({
        symbol: mover.symbol,
        companyName: mover.companyName ?? null,
        category,
        ltp: mover.ltp,
        pChange: mover.pChange,
        prediction: predictFromBars({
          symbol: mover.symbol,
          category,
          ltp: mover.ltp,
          pChange: mover.pChange,
          bars: barsBySymbol.get(mover.symbol) ?? [],
          quote: mover.quote ?? null,
        }),
      })),
    );

    await persistItems(slotRow.id, rows);

    const readyCount = rows.filter((r) => r.prediction.status === "ready").length;
    const reducedCount = rows.filter((r) => r.prediction.status === "reduced").length;
    const unavailableCount = rows.filter((r) => r.prediction.status === "unavailable").length;
    const firstError = categories.find((c) => c.error)?.error ?? null;
    const status: "ok" | "partial" | "failed" =
      rows.length === 0 ? "failed" : firstError || unavailableCount > 0 ? "partial" : "ok";
    const durationMs = Date.now() - startedAt;

    await db8.orm.public.MarketScanSlot.where({ id: slotRow.id }).update({
      status,
      totalCount: rows.length,
      readyCount,
      reducedCount,
      unavailableCount,
      durationMs,
      error: firstError,
      updatedAt: new Date(),
    });

    logger.info({
      msg: "[MarketScan] slot finished",
      tradingDate,
      slot,
      slotId: slotRow.id,
      status,
      totalCount: rows.length,
      readyCount,
      reducedCount,
      unavailableCount,
      durationMs,
    });

    return {
      skipped: false,
      slotId: slotRow.id,
      tradingDate,
      slot,
      status,
      totalCount: rows.length,
      readyCount,
      reducedCount,
      unavailableCount,
      durationMs,
      reused: false,
    };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await db8.orm.public.MarketScanSlot.where({ id: slotRow.id })
      .update({ status: "failed", error, durationMs: Date.now() - startedAt, updatedAt: new Date() })
      .catch(() => {});
    logger.error({ msg: "[MarketScan] slot failed", tradingDate, slot, error });
    return {
      skipped: false,
      slotId: slotRow.id,
      tradingDate,
      slot,
      status: "failed",
      totalCount: 0,
      readyCount: 0,
      reducedCount: 0,
      unavailableCount: 0,
      durationMs: Date.now() - startedAt,
      reused: false,
    };
  }
}
