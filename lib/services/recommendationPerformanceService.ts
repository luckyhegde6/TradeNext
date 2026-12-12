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

/** Days after which an active Daily tracker expires (Spec 53). */
export const TRACKER_MAX_AGE_DAYS = 90;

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
  /** Include trackers created today (default true, Spec 53). */
  includeToday?: boolean;
  /** Read surface: daily trackers (default) or swing signals (Spec 53). */
  scope?: "daily" | "swing";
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
    { key: "analysisMode", label: "Analysis Mode", defaultValue: true },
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
    confidence: t.confidence != null ? Number(Number(t.confidence).toFixed(1)) : null,
    reasoning: t.reasoning ?? null,
    lastCheckedAt: t.lastCheckedAt ? t.lastCheckedAt.toISOString() : null,
    createdAt: t.createdAt.toISOString(),
    analysisMode: (t.analysisMode as any) ?? null,
  };
}

// ─── Swing scope (Spec 53) ───────────────────────────────────────────────

/** Bound for the read-only SwingSignal projection (Spec 53 §9). */
const SWING_SCOPE_LIMIT = 5000;

/** Parse a JSONb `analysis` payload without trusting its shape. */
function readJsonObject(raw: unknown): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

/** Map one SwingSignal row to the shared PerformanceListItem shape (read-only). */
export function toSwingListItem(s: Record<string, unknown>): PerformanceListItem {
  const analysis = readJsonObject(s.analysis);
  const entryPrice = Number(s.price ?? 0);
  const currentPrice = s.currentPrice != null ? Number(s.currentPrice) : null;
  const createdAt = new Date(String(s.postedAt ?? s.createdAt ?? new Date().toISOString()));
  const daysTracked = Math.max(
    1,
    Math.floor((Date.now() - createdAt.getTime()) / (1000 * 60 * 60 * 24)) + 1,
  );
  const returnPercent =
    s.returnPercent != null
      ? Number(Number(s.returnPercent).toFixed(2))
      : currentPrice != null && entryPrice > 0
        ? Number((((currentPrice - entryPrice) / entryPrice) * 100).toFixed(2))
        : null;
  const action = analysis.action;
  const aiRecommendation =
    typeof action === "string"
      ? action === "LONG"
        ? "BUY"
        : action === "SHORT"
          ? "SELL"
          : action === "OBSERVE"
            ? "HOLD"
            : action
      : s.aiRecommendation != null
        ? String(s.aiRecommendation)
        : null;
  const rawConfidence = s.confidence ?? analysis.confidence;
  const rawLastChecked = s.lastCheckedAt;
  const analysisMode = (s.analysisMode ?? analysis.analysisMode) as PerformanceListItem["analysisMode"];

  return {
    id: String(s.id ?? ""),
    symbol: String(s.symbol ?? ""),
    status: String(s.status ?? "active"),
    category: "swing",
    entryPrice,
    currentPrice,
    targetPrice: s.targetPrice != null ? Number(s.targetPrice) : null,
    stopLoss: s.stopLoss != null ? Number(s.stopLoss) : null,
    returnPercent,
    daysTracked,
    aiRecommendation,
    confidence: rawConfidence != null ? Number(Number(rawConfidence).toFixed(1)) : null,
    reasoning: typeof analysis.reasoning === "string" ? analysis.reasoning : null,
    lastCheckedAt:
      rawLastChecked != null ? new Date(String(rawLastChecked)).toISOString() : null,
    createdAt: createdAt.toISOString(),
    analysisMode: analysisMode ?? null,
  };
}

/** Read-only SwingSignal projection for `scope=swing` (no writes, Spec 53). */
async function getSwingPerformanceList(query: PerformanceQuery): Promise<PerformanceListResponse> {
  const { limit = 50, offset = 0, status, recommendation, sort = "createdAt", order = "desc" } = query;

  const rows = (await db8.orm.public.SwingSignal
    .orderBy(
      orderByField(db8.orm.public.SwingSignal, "postedAt", "desc", [
        "postedAt",
        "createdAt",
        "symbol",
        "confidence",
        "price",
        "currentPrice",
        "targetPrice",
        "stopLoss",
        "lastCheckedAt",
      ]),
    )
    .limit(SWING_SCOPE_LIMIT)
    .all()) as Record<string, unknown>[];

  let items = rows
    .map(toSwingListItem)
    .filter((r) => r.id !== "" && r.symbol !== "");

  if (status === "tracking") items = items.filter((r) => r.status === "active" || r.status === "tracking");
  else if (status) items = items.filter((r) => r.status === status);
  if (recommendation) items = items.filter((r) => r.aiRecommendation === recommendation);

  const dir = order === "asc" ? 1 : -1;
  const sortValue = (r: PerformanceListItem): number | string => {
    switch (sort) {
      case "returnPercent":
        return r.returnPercent ?? -Infinity;
      case "symbol":
        return r.symbol;
      case "confidence":
        return r.confidence ?? -Infinity;
      case "entryPrice":
        return r.entryPrice;
      case "currentPrice":
        return r.currentPrice ?? -Infinity;
      case "targetPrice":
        return r.targetPrice ?? -Infinity;
      case "stopLoss":
        return r.stopLoss ?? -Infinity;
      case "daysTracked":
        return r.daysTracked;
      case "lastCheckedAt":
        return r.lastCheckedAt ?? "";
      case "createdAt":
      default:
        return r.createdAt;
    }
  };
  items = [...items].sort((a, b) => {
    const av = sortValue(a);
    const bv = sortValue(b);
    return typeof av === "string"
      ? dir * av.localeCompare(bv as string)
      : dir * ((av as number) - (bv as number));
  });

  return {
    items: items.slice(offset, offset + Math.min(limit, 200)),
    total: items.length,
    columns: getPerformanceColumns(),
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
    confidence: t.confidence != null ? Number(Number(t.confidence).toFixed(1)) : null,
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
  const {
    limit = 50,
    offset = 0,
    status,
    category,
    recommendation,
    sort = "createdAt",
    order = "desc",
    includeToday = true,
  } = query;

  const sqlite = getSqliteFallback();
  if (!sqlite) return null;

  try {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const statusValues =
      status === "tracking" ? ["active", "tracking"] : status ? [status] : undefined;
    const trackers = sqlite.getRecommendationTrackers({
      status: statusValues,
      limit: 5000,
    });

    let rows = trackers
      .map(listItemFromMirrorTracker)
      .filter((x): x is PerformanceListItem => x !== null)
      .filter((r) => {
        const created = new Date(r.createdAt);
        if (Number.isNaN(created.getTime())) return false;
        // Spec 53: includeToday defaults true; only exclude today when false.
        if (!includeToday && created.getTime() >= todayStart.getTime()) return false;
        if (statusValues && !statusValues.includes(r.status)) return false;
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
    includeToday = true,
    scope = "daily",
  } = query;

  const cacheKey = `${PERFORMANCE_CACHE_KEY}:${scope}:${includeToday}:${limit}:${offset}:${status ?? "*"}:${category ?? "*"}:${recommendation ?? "*"}:${sort}:${order}`;
  const cached = recommendationsCache.get<PerformanceListResponse>(cacheKey);
  if (cached) {
    return cached;
  }

  if (scope === "swing") {
    const swingResponse = await getSwingPerformanceList(query);
    recommendationsCache.set(cacheKey, swingResponse, PERFORMANCE_CACHE_TTL_SECONDS);
    return swingResponse;
  }

  // Start of today. Spec 53: includeToday defaults true, so the next-day
  // exclusion only applies when the caller explicitly asks for it.
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  let base = db8.orm.public.RecommendationTracker;
  if (!includeToday) base = base.where((r) => r.createdAt.lt(todayStart));
  // "tracking" is the UI's canonical filter but the dominant real status is
  // "active" (contract default / daily writes) with legacy "tracking" rows.
  if (status === "tracking") base = base.where((r) => r.status.in(["active", "tracking"]));
  else if (status) base = base.where({ status });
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

// ─── Lifecycle helpers (Spec 53) ─────────────────────────────────────────

/**
 * Split active trackers into those to close (symbol absent from today's picks)
 * and those kept. Pure; run promotion uses it after persisting the new set.
 */
export function splitTrackersForPromotion(
  activeTrackers: Array<{ id: string; symbol: string }>,
  todaysSymbols: Iterable<string>,
): { toClose: string[]; kept: number } {
  const today = new Set(Array.from(todaysSymbols, (s) => String(s).toUpperCase()));
  const toClose: string[] = [];
  for (const t of activeTrackers) {
    if (!today.has(String(t.symbol).toUpperCase())) toClose.push(String(t.id));
  }
  return { toClose, kept: activeTrackers.length - toClose.length };
}

// ─── 90-day expiry sweep (Spec 53) ───────────────────────────────────────

/**
 * Expire active Daily trackers older than {@link TRACKER_MAX_AGE_DAYS}.
 *
 * Bounded (500 per sweep), idempotent (only active/tracking rows match) and
 * terminal statuses are never rewritten. Called from the daily performance
 * check so the Performance tab stops showing ~90-day-old "Tracking" rows.
 */
export async function expireStaleTrackers(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TRACKER_MAX_AGE_DAYS * 24 * 60 * 60 * 1000);

  const stale = (
    await db8.orm.public.RecommendationTracker
      .where((r) => r.status.in(["active", "tracking"]) && r.createdAt.lt(cutoff))
      .limit(500)
      .all()
  ).filter(
    // Re-check in memory: a loose adapter/mock must never expire a terminal or
    // fresh row just because it ignored the where predicate.
    (t) =>
      ["active", "tracking"].includes(String(t.status)) &&
      t.createdAt instanceof Date &&
      t.createdAt.getTime() < cutoff.getTime(),
  );

  if (stale.length === 0) return 0;

  let expired = 0;
  for (const tracker of stale) {
    await db8.orm.public.RecommendationTracker
      .where({ id: tracker.id })
      .update({ status: "expired", lastCheckedAt: now });
    expired++;
  }

  invalidateRecommendationsCache();
  logger.info({ msg: "Expired stale recommendation trackers", expired, maxAgeDays: TRACKER_MAX_AGE_DAYS });
  return expired;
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
