/**
 * Recommendation Performance Service (v3.5.0)
 *
 * Backs the public Performance tab on /recommendations:
 *   - getPerformanceList(): paginated, filterable list of recommendation trackers
 *     with computed return %, days tracked, and dynamic column metadata.
 *   - getPerformanceColumns(): column metadata the UI can toggle.
 *   - archiveRecommendations(): 360-day archival sweep — snapshots old trackers
 *     into RecommendationArchive then hard-deletes them (statusHistory survives
 *     as JSON inside the archive; daily_recommendation_stocks survive via
 *     trackerId SetNull).
 *
 * Lifecycle (locked decision): tracking → target_achieved / stop_loss_hit → archived.
 * There is NO 30-day expiry anymore. Archival is age ≥ 360 days ONLY; target/SL
 * hits are flags, not triggers (tracker stays visible until it ages out).
 *
 * @module recommendationPerformanceService
 * @version 3.5.0
 */

import { db8 } from "@/lib/prisma";
import { orderByField } from "@prisma/orm-postgres/orm-client";
import { dynamicRawQuery } from "@/lib/db-raw";
import logger from "@/lib/logger";
import { recommendationsCache } from "@/lib/cache";
import { createAuditLog } from "@/lib/audit";
import { getSqliteFallback } from "@/lib/sqlite";
import { isDbUnavailableError } from "@/lib/db-utils";

// ─── Constants ───────────────────────────────────────────────────────────

/** Days after which a tracker is archived (snapshot + hard-delete). */
export const ARCHIVE_AFTER_DAYS = 360;

/** Performance list cache TTL (15 min — prices update daily, no need for 23h). */
const PERFORMANCE_CACHE_TTL_SECONDS = 900;

const PERFORMANCE_CACHE_KEY = "recommendations:performance";

// ─── Types ───────────────────────────────────────────────────────────────

export interface PerformanceQuery {
  limit?: number;
  offset?: number;
  status?: string;
  category?: string; // btst | short | swing | medium | long
  recommendation?: string; // BUY | HOLD | SELL
  sort?:
    | "createdAt"
    | "returnPercent"
    | "symbol"
    | "confidence"
    | "entryPrice"
    | "currentPrice"
    | "targetPrice"
    | "stopLoss"
    | "daysTracked"
    | "lastCheckedAt";
  order?: "asc" | "desc";
}

export interface PerformanceListItem {
  id: string;
  symbol: string;
  status: string;
  category: string | null; // timeHorizon
  entryPrice: number;
  currentPrice: number | null;
  targetPrice: number | null;
  stopLoss: number | null;
  returnPercent: number | null;
  daysTracked: number;
  aiRecommendation: string | null;
  confidence: number | null;
  reasoning: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
  analysisMode?: "AI Targets" | "Prediction Targets" | null;
}

export interface PerformanceColumn {
  key: string;
  label: string;
  sortable?: boolean;
  filterable?: boolean;
  align?: "left" | "right" | "center";
  defaultValue?: boolean; // whether the column is shown by default in the UI
  hint?: string;
}

export interface PerformanceListResponse {
  items: PerformanceListItem[];
  total: number;
  columns: PerformanceColumn[];
}

export interface ArchiveResult {
  archived: number;
  failed: number;
  executionTimeMs: number;
}

// ─── Column metadata (dynamic UI) ────────────────────────────────────────

export function getPerformanceColumns(): PerformanceColumn[] {
  return [
    { key: "symbol", label: "Symbol", sortable: true, defaultValue: true },
    { key: "status", label: "Status", filterable: true, defaultValue: true },
    { key: "category", label: "Category", filterable: true, defaultValue: true, hint: "btst | short | swing | medium | long" },
    { key: "entryPrice", label: "Entry", sortable: true, align: "right", defaultValue: true },
    { key: "currentPrice", label: "Current", sortable: true, align: "right", defaultValue: true },
    { key: "targetPrice", label: "Target", sortable: true, align: "right", defaultValue: true },
    { key: "stopLoss", label: "Stop Loss", sortable: true, align: "right", defaultValue: true },
    { key: "returnPercent", label: "Return %", sortable: true, align: "right", defaultValue: true },
    { key: "daysTracked", label: "Days Tracked", sortable: true, align: "right", defaultValue: false },
    { key: "aiRecommendation", label: "AI View", filterable: true, defaultValue: true },
    { key: "confidence", label: "Confidence", sortable: true, align: "right", defaultValue: true },
    { key: "reasoning", label: "AI Reasoning", defaultValue: false },
    { key: "lastCheckedAt", label: "Last Checked", sortable: true, align: "right", defaultValue: false },
    { key: "createdAt", label: "Recommended", sortable: true, align: "right", defaultValue: false },
  ];
}

// ─── Helpers ─────────────────────────────────────────────────────────────

function toListItem(t: {
  id: string;
  symbol: string;
  status: string;
  timeHorizon: string;
  entryPrice: number;
  currentPrice: number | null;
  targetPrice: number;
  stopLoss: number;
  aiRecommendation: string;
  confidence: number;
  reasoning: string | null;
  lastCheckedAt: Date | null;
  createdAt: Date;
  analysisMode?: string | null;
}): PerformanceListItem {
  const returnPercent =
    t.currentPrice != null
      ? ((t.currentPrice - t.entryPrice) / t.entryPrice) * 100
      : null;
  const daysTracked = Math.max(
    1,
    Math.floor((Date.now() - t.createdAt.getTime()) / (1000 * 60 * 60 * 24)) + 1,
  );

  return {
    id: t.id,
    symbol: t.symbol,
    status: t.status,
    category: t.timeHorizon ?? null,
    entryPrice: t.entryPrice,
    currentPrice: t.currentPrice,
    targetPrice: t.targetPrice,
    stopLoss: t.stopLoss,
    returnPercent: returnPercent != null ? Number(returnPercent.toFixed(2)) : null,
    daysTracked,
    aiRecommendation: t.aiRecommendation ?? null,
    confidence: t.confidence ?? null,
    reasoning: t.reasoning ?? null,
    lastCheckedAt: t.lastCheckedAt ? t.lastCheckedAt.toISOString() : null,
    createdAt: t.createdAt.toISOString(),
    analysisMode: (t.analysisMode as any) ?? null,
  };
}

// ─── SQLite fallback (P6003 hold) ─────────────────────────────────────────

/**
 * Map a SQLite-mirror recommendation_tracker row (camelCase, rehydrated) to a
 * PerformanceListItem. Defensive coercion + null-guards: a malformed row is
 * dropped (returns null) rather than poisoning the table.
 */
function listItemFromMirrorTracker(t: Record<string, unknown>): PerformanceListItem | null {
  const id = String(t.id ?? "");
  const symbol = String(t.symbol ?? "");
  if (!id || !symbol) return null;

  const createdAt = t.createdAt instanceof Date ? t.createdAt : new Date(String(t.createdAt ?? ""));
  if (Number.isNaN(createdAt.getTime())) return null;

  const entryPrice = Number(t.entryPrice ?? 0);
  const currentPrice = t.currentPrice != null ? Number(t.currentPrice) : null;
  const targetPrice = t.targetPrice != null ? Number(t.targetPrice) : null;
  const stopLoss = t.stopLoss != null ? Number(t.stopLoss) : null;
  const returnPercent =
    currentPrice != null ? Number((((currentPrice - entryPrice) / entryPrice) * 100).toFixed(2)) : null;
  const daysTracked = Math.max(
    1,
    Math.floor((Date.now() - createdAt.getTime()) / (1000 * 60 * 60 * 24)) + 1,
  );

  let lastCheckedAt: string | null = null;
  if (t.lastCheckedAt != null) {
    const lastChecked = t.lastCheckedAt instanceof Date ? t.lastCheckedAt : new Date(String(t.lastCheckedAt));
    if (!Number.isNaN(lastChecked.getTime())) lastCheckedAt = lastChecked.toISOString();
  }

  return {
    id,
    symbol,
    status: String(t.status ?? "active"),
    category: t.timeHorizon != null ? String(t.timeHorizon) : null,
    entryPrice,
    currentPrice,
    targetPrice,
    stopLoss,
    returnPercent,
    daysTracked,
    aiRecommendation: t.aiRecommendation != null ? String(t.aiRecommendation) : null,
    confidence: t.confidence != null ? Number(t.confidence) : null,
    reasoning: t.reasoning != null ? String(t.reasoning) : null,
    lastCheckedAt,
    createdAt: createdAt.toISOString(),
    analysisMode: t.analysisMode != null ? (String(t.analysisMode) as any) : null,
  };
}

/**
 * Performance list straight from the SQLite mirror — NO Prisma ops (this only
 * runs under the plan-limit hold/breaker). Total is the filtered count (an
 * approximation of the Prisma COUNT: the mirror holds up to 5000 trackers and
 * drop-archived ones are deleted via `deleteRecommendationTracker`).
 *
 * Returns null when the mirror is unavailable or the read throws — the caller
 * rethrows the ORIGINAL error in that case (never silent masking).
 */
function getPerformanceListFromSqlite(query: PerformanceQuery): PerformanceListResponse | null {
  const { limit = 50, offset = 0, status, category, recommendation, sort = "createdAt", order = "desc" } = query;

  const sqlite = getSqliteFallback();
  if (!sqlite) return null;

  try {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const trackers = sqlite.getRecommendationTrackers({
      status: status ? [status] : undefined,
      limit: 5000,
    });

    let rows = trackers
      .map(listItemFromMirrorTracker)
      .filter((x): x is PerformanceListItem => x !== null)
      .filter((r) => {
        const created = new Date(r.createdAt);
        if (Number.isNaN(created.getTime()) || created.getTime() >= todayStart.getTime()) return false; // next-day promotion
        if (status && r.status !== status) return false;
        if (category && r.category !== category) return false;
        if (recommendation && r.aiRecommendation !== recommendation) return false;
        return true;
      });

    const dir = order === "asc" ? 1 : -1;
    rows = rows.sort((a, b) => {
      let cmp = 0;
      switch (sort) {
        case "returnPercent":
          cmp = (a.returnPercent ?? -Infinity) - (b.returnPercent ?? -Infinity);
          break;
        case "daysTracked":
          cmp = a.daysTracked - b.daysTracked;
          break;
        case "symbol":
          cmp = a.symbol.localeCompare(b.symbol);
          break;
        case "confidence":
          cmp = (a.confidence ?? -Infinity) - (b.confidence ?? -Infinity);
          break;
        case "entryPrice":
          cmp = a.entryPrice - b.entryPrice;
          break;
        case "currentPrice":
          cmp = (a.currentPrice ?? -Infinity) - (b.currentPrice ?? -Infinity);
          break;
        case "targetPrice":
          cmp = (a.targetPrice ?? -Infinity) - (b.targetPrice ?? -Infinity);
          break;
        case "stopLoss":
          cmp = (a.stopLoss ?? -Infinity) - (b.stopLoss ?? -Infinity);
          break;
        case "lastCheckedAt":
          cmp = String(a.lastCheckedAt ?? "").localeCompare(String(b.lastCheckedAt ?? ""));
          break;
        case "createdAt":
        default:
          cmp = a.createdAt.localeCompare(b.createdAt);
          break;
      }
      return dir * cmp;
    });

    const items = rows.slice(offset, offset + Math.min(limit, 200));
    return { items, total: rows.length, columns: getPerformanceColumns() };
  } catch (error) {
    logger.warn({
      msg: "SQLite performance fallback failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

// ─── Public list (cached 15 min) ─────────────────────────────────────────

/**
 * Bridge trackers whose currentPrice is null with the latest close from
 * `daily_prices` (single batched DISTINCT ON query — no N+1). The 4PM IST
 * perf-check cron keeps currentPrice fresh for trackers, but newly settled
 * trackers or days without a run can lag; this guarantees the Current column
 * and Return % never show "—" while a daily_prices row exists.
 */
async function bridgeMissingCurrentPrices<T extends { symbol: string; currentPrice: number | null }>(
  rows: T[],
): Promise<T[]> {
  const missing = rows.filter((r) => r.currentPrice == null);
  if (missing.length === 0) return rows;

  const symbols = [...new Set(missing.map((r) => r.symbol))];
  try {
    const priceRows = await dynamicRawQuery<{ ticker: string; close: number }>(
      `SELECT DISTINCT ON (ticker) ticker, close::float8 as close
      FROM daily_prices
      WHERE ticker = ANY($1)
      ORDER BY ticker, "tradeDate" DESC`,
      [symbols],
    );
    const priceMap = new Map(priceRows.map((p) => [p.ticker, p.close]));
    return rows.map((r) =>
      r.currentPrice == null && priceMap.has(r.symbol)
        ? { ...r, currentPrice: priceMap.get(r.symbol)! }
        : r,
    );
  } catch (error) {
    logger.warn({
      msg: "Current-price bridge failed for performance list",
      error: error instanceof Error ? error.message : String(error),
    });
    return rows;
  }
}

/**
 * Get the performance list of recommendation trackers.
 *
 * Only trackers created BEFORE today are shown ("next-day promotion") so the
 * Today's Picks tab keeps fresh picks and Performance holds settled trackers.
 * Results are cached 15 minutes; invalidate via {@link invalidateRecommendationsCache}.
 */
export async function getPerformanceList(query: PerformanceQuery = {}): Promise<PerformanceListResponse> {
  const {
    limit = 50,
    offset = 0,
    status,
    category,
    recommendation,
    sort = "createdAt",
    order = "desc",
  } = query;

  const cacheKey = `${PERFORMANCE_CACHE_KEY}:${limit}:${offset}:${status ?? "*"}:${category ?? "*"}:${recommendation ?? "*"}:${sort}:${order}`;
  const cached = recommendationsCache.get<PerformanceListResponse>(cacheKey);
  if (cached) {
    return cached;
  }

  // Start of today — exclude trackers created today (next-day promotion)
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  let base = db8.orm.public.RecommendationTracker.where((r) => r.createdAt.lt(todayStart));
  if (status) base = base.where({ status });
  if (category) base = base.where({ timeHorizon: category });
  if (recommendation) base = base.where({ aiRecommendation: recommendation });

  // Effective stored-field order:
  // - returnPercent is computed, not stored → fetch ALL matching trackers
  //   (bounded, next-day-promoted, cached 15 min) then sort + slice in JS.
  // - daysTracked is INVERSE-monotonic with createdAt → flip the direction.
  // - every other sort key maps to the matching tracker column.
  let effectiveSort = sort;
  let effectiveOrder = order;
  if (sort === "returnPercent") {
    effectiveSort = "createdAt";
  } else if (sort === "daysTracked") {
    effectiveSort = "createdAt";
    effectiveOrder = order === "asc" ? "desc" : "asc";
  }
  const ordered = base.orderBy(
    orderByField(
      db8.orm.public.RecommendationTracker,
      effectiveSort,
      effectiveOrder,
      ["createdAt", "symbol", "confidence", "entryPrice", "currentPrice", "targetPrice", "stopLoss", "lastCheckedAt"],
    ),
  );

  let response: PerformanceListResponse;

  try {
    const total = (await base.aggregate((a) => ({ n: a.count() }))).n;

    if (sort === "returnPercent") {
      const all = await ordered.limit(5000).all(); // safety bound; cache makes re-fetch cheap
      const bridged = await bridgeMissingCurrentPrices(all);
      const allItems = bridged.map(toListItem);
      allItems.sort((a, b) => {
        const av = a.returnPercent ?? -Infinity;
        const bv = b.returnPercent ?? -Infinity;
        return order === "desc" ? bv - av : av - bv;
      });
      const items = allItems.slice(offset, offset + Math.min(limit, 200));

      response = {
        items,
        total,
        columns: getPerformanceColumns(),
      };
    } else {
      const rows = await ordered.limit(Math.min(limit, 200)).offset(offset).all();

      const bridged = await bridgeMissingCurrentPrices(rows);
      const items = bridged.map(toListItem);

      response = {
        items,
        total,
        columns: getPerformanceColumns(),
      };
    }
  } catch (error) {
    if (!isDbUnavailableError(error)) throw error;
    logger.warn({
      msg: "Performance list DB read failed — serving SQLite mirror fallback",
      error: error instanceof Error ? error.message : String(error),
    });
    const fallback = getPerformanceListFromSqlite(query);
    if (!fallback) throw error;
    response = fallback;
  }

  recommendationsCache.set(cacheKey, response, PERFORMANCE_CACHE_TTL_SECONDS);
  return response;
}

// ─── 360-day archival sweep ──────────────────────────────────────────────

/**
 * Archive trackers older than 360 days.
 *
 * For each eligible tracker:
 *   1. Load its full statusHistory (will be cascade-deleted on tracker delete).
 *   2. Snapshot everything into RecommendationArchive (statusHistory as JSON).
 *   3. Hard-delete the tracker. daily_recommendation_stocks survive (SetNull),
 *      and the run data remains untouched.
 *
 * Idempotent: skips trackers already archived (defensive check on trackerId).
 * Uses runInChunks (bounded concurrency) — NEVER an interactive $transaction
 * (5s interactive-transaction timeout).
 */
export async function archiveRecommendations(): Promise<ArchiveResult> {
  const startTime = Date.now();
  const cutoff = new Date(Date.now() - ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000);

  const eligible = await db8.orm.public.RecommendationTracker
    .where((r) => r.createdAt.lte(cutoff))
    .limit(500) // bound each sweep
    .all();

  if (eligible.length === 0) {
    logger.info({ msg: "Recommendation archival sweep: nothing to archive" });
    return { archived: 0, failed: 0, executionTimeMs: 0 };
  }

  // Idempotency: skip trackerIds already snapshotted (crash-recovery safety)
  const existingArchives = await db8.orm.public.RecommendationArchive
    .where((r) => r.trackerId.in(eligible.map((e) => e.id)))
    .select("trackerId")
    .all();
  const archivedSet = new Set(existingArchives.map((a) => a.trackerId));
  const toArchive = eligible.filter((t) => !archivedSet.has(t.id));

  let archived = 0;
  let failed = 0;

  // Batch snapshot + delete per tracker; bounded concurrency via runInChunks
  const ops = toArchive.map((tracker) => async () => {
    try {
      const history = await db8.orm.public.RecommendationStatusHistory
        .where({ trackerId: tracker.id })
        .orderBy((r) => r.createdAt.asc())
        .all();

      const daysTracked = Math.max(
        1,
        Math.floor((Date.now() - tracker.createdAt.getTime()) / (1000 * 60 * 60 * 24)) + 1,
      );
      const returnPercent =
        tracker.currentPrice != null
          ? ((tracker.currentPrice - tracker.entryPrice) / tracker.entryPrice) * 100
          : null;

      const archivedRow = await db8.orm.public.RecommendationArchive.create({
        symbol: tracker.symbol,
          trackerId: tracker.id,
          runDate: tracker.createdAt,
          entryPrice: tracker.entryPrice,
          currentPrice: tracker.currentPrice,
          targetPrice: tracker.targetPrice,
          stopLoss: tracker.stopLoss,
          category: tracker.timeHorizon ?? null,
          aiRecommendation: tracker.aiRecommendation ?? null,
          confidence: tracker.confidence ?? null,
          reasoning: tracker.reasoning ?? null,
          riskFactors: (tracker.riskFactors as never) ?? undefined,
          screenerAttribution: (tracker.screenerAttribution as never) ?? undefined,
          finalStatus: tracker.status,
          returnPercent: returnPercent != null ? Number(returnPercent.toFixed(2)) : null,
          daysTracked,
          statusHistory: history.map((h) => ({
            previousStatus: h.previousStatus,
            newStatus: h.newStatus,
            triggerSource: h.triggerSource,
            metadata: h.metadata,
            createdAt: h.createdAt.toISOString(),
          })),
          archivedReason: "age_360d",
      });

      // Write-through mirror (read-first, non-fatal): mirror the archive
      // snapshot + the tracker delete so SQLite-first reads never serve
      // archived trackers. Prisma stays the writer of truth — the 6h/12h
      // syncFromPrisma re-backfills the mirror rows regardless.
      const sqlite = getSqliteFallback();
      if (sqlite) {
        sqlite.insertRecommendationArchive({ ...archivedRow });
        sqlite.deleteRecommendationTracker(tracker.id);
      }

      // Hard-delete tracker (statusHistory cascade-deletes; dailyStocks SetNull)
      await db8.orm.public.RecommendationTracker.where({ id: tracker.id }).delete();

      await createAuditLog({
        action: "RECOMMENDATION_ARCHIVED",
        resource: "recommendation_tracker",
        resourceId: tracker.id,
        metadata: {
          symbol: tracker.symbol,
          finalStatus: tracker.status,
          daysTracked,
          returnPercent,
          reason: "age_360d",
        },
      });

      archived++;
    } catch (error) {
      failed++;
      logger.error({
        msg: "Failed to archive recommendation tracker",
        trackerId: tracker.id,
        symbol: tracker.symbol,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  await runInChunks(ops, 10, (chunk) => Promise.all(chunk.map((op) => op())));

  invalidateRecommendationsCache();

  const executionMs = Date.now() - startTime;
  logger.info({ msg: "Recommendation archival sweep completed", archived, failed, executionTimeMs: executionMs });

  return { archived, failed, executionTimeMs: executionMs };
}

/** Invalidate the performance list cache (called after any tracker write). */
export function invalidateRecommendationsCache(): void {
  for (const key of recommendationsCache.keys()) {
    if (key.startsWith(PERFORMANCE_CACHE_KEY)) {
      recommendationsCache.del(key);
    }
  }
  // Also clear the Today's Picks + history caches (same NodeCache instance)
  recommendationsCache.flushAll();
  logger.debug({ msg: "Recommendations caches invalidated" });
}

// ─── runInChunks (bounded concurrency, mirrors dailyRecommendationService) ─

async function runInChunks<T>(
  items: T[],
  chunkSize: number,
  fn: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    await fn(items.slice(i, i + chunkSize));
  }
}
