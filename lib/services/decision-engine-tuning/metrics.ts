// lib/services/decision-engine-tuning/metrics.ts
// Spec 50 §4D: read-only aggregate metrics. No per-version attribution exists
// today, so a requested paramSetId is honestly INSUFFICIENT DATA.

import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { readTuningConfig } from "./persistence";
import {
  EXCLUDED_STATUSES,
  TERMINAL_STATUSES,
  type DrilldownResponse,
  type DrilldownRow,
  type EvaluationMetrics,
  type SeriesPoint,
  type SensitivityResult,
  type StatusCard,
  type TuningScope,
} from "./types";

const HIT = "target_achieved";
const TERMINAL = new Set<string>(TERMINAL_STATUSES);
const EXCLUDED = new Set<string>(EXCLUDED_STATUSES);

interface Sample {
  status: string;
  returnPct: number | null;
}

function isEligible(s: Sample): boolean {
  return !EXCLUDED.has(s.status) && TERMINAL.has(s.status) && s.returnPct != null && Number.isFinite(s.returnPct);
}

function summarize(scope: TuningScope, samples: Sample[], paramSetId?: string): EvaluationMetrics {
  if (paramSetId) {
    return {
      scope,
      paramSetId,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "No paramSetId attribution exists on current rows; per-version performance cannot be computed.",
    };
  }
  const eligible = samples.filter(isEligible);
  if (eligible.length === 0) {
    return {
      scope,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "No eligible terminal rows with realized return.",
    };
  }
  const hits = eligible.filter((s) => s.status === HIT).length;
  const totalReturn = eligible.reduce((sum, s) => sum + (s.returnPct ?? 0), 0);
  return {
    scope,
    sampleCount: eligible.length,
    hitRate: hits / eligible.length,
    averageReturnPct: totalReturn / eligible.length,
    status: "ok",
    reason: "Aggregate only; not attributable to a parameter version.",
  };
}

/** Read-only Daily + Swing aggregate metrics from existing rows. Never throws. */
export async function computePerformanceMetrics(
  scope: TuningScope,
  paramSetId?: string,
): Promise<EvaluationMetrics> {
  if (paramSetId) return summarize(scope, [], paramSetId);
  try {
    let samples: Sample[];
    if (scope === "daily") {
      const rows = await db8.orm.public.RecommendationTracker
        .select("status", "entryPrice", "currentPrice")
        .all();
      samples = rows.map((r) => {
        const entry = Number(r.entryPrice);
        const current = r.currentPrice == null ? NaN : Number(r.currentPrice);
        const ret =
          Number.isFinite(entry) && entry > 0 && Number.isFinite(current) ? ((current - entry) / entry) * 100 : null;
        return { status: String(r.status), returnPct: ret };
      });
    } else {
      const rows = await db8.orm.public.SwingSignal
        .select("status", "returnPercent")
        .all();
      samples = rows.map((r) => ({
        status: String(r.status),
        returnPct: r.returnPercent == null ? null : Number(r.returnPercent),
      }));
    }
    return summarize(scope, samples);
  } catch (error) {
    logger.info({
      msg: "Decision tuning metrics unavailable",
      scope,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      scope,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "Metrics source unavailable.",
    };
  }
}

/** Sensitivity needs a real evaluator + replay/holdout data; none exists yet. */
export async function computeSensitivity(
  paramKey: string,
  scenario: string,
): Promise<SensitivityResult> {
  return {
    paramKey,
    scenario,
    points: [],
    status: "insufficient-data",
    reason: "No approved evaluator, replay, or holdout data; no synthetic series is produced.",
  };
}

// ─── Spec 54 T4: Daily/Swing analytics (aggregate reads only) ───────────────

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
// shortcut: series reads cap at 20 000 rows per source; upgrade to SQL
// date_trunc/groupBy aggregates if a window ever exceeds the cap.
const MAX_SERIES_ROWS = 20_000;
const MAX_DRILLDOWN_LIMIT = 200;

type StatusCountRow = { status?: unknown; n?: unknown };

function statusCounts(rows: StatusCountRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const status = String(row.status ?? "");
    if (status) counts.set(status, Number(row.n ?? 0));
  }
  return counts;
}

/** IST calendar day (UTC+05:30) as YYYY-MM-DD. */
function istDayKey(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Contiguous IST-day keys ending today, plus the IST-midnight start instant. */
function istDayWindow(now: Date, days: number): { keys: string[]; from: Date } {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    keys.push(new Date(shifted.getTime() - i * DAY_MS).toISOString().slice(0, 10));
  }
  return { keys, from: new Date(Date.parse(`${keys[0]}T00:00:00.000Z`) - IST_OFFSET_MS) };
}

async function activeWindow(
  scope: TuningScope,
): Promise<Pick<SeriesResult, "attribution" | "window">> {
  const config = await readTuningConfig(scope);
  if (config?.currentParamSetId) {
    return {
      attribution: "window-approximate",
      window: { paramSetId: config.currentParamSetId, from: config.createdAt, to: null },
    };
  }
  return { attribution: "aggregate" };
}

/**
 * Headline cards. Daily uses the exact queries behind
 * /api/admin/recommendations so the numbers reconcile; Swing has no admin
 * aggregate yet, so it reads SwingAnalysisJob/SwingSignal directly.
 */
export async function getScopeCards(scope: TuningScope): Promise<StatusCard[]> {
  if (scope === "daily") {
    const [totalRuns, activeTrackers, byStatus] = await Promise.all([
      db8.orm.public.DailyRecommendationRun.aggregate((a) => ({ n: a.count() })),
      db8.orm.public.RecommendationTracker
        // "active" is the dominant real status; "tracking" is legacy.
        .where((r) => r.status.in(["active", "tracking"]))
        .aggregate((a) => ({ n: a.count() })),
      db8.orm.public.RecommendationTracker.groupBy("status").aggregate((a) => ({ n: a.count() })),
    ]);
    const counts = statusCounts(byStatus);
    return [
      { key: "totalRuns", label: "Total Runs", value: Number(totalRuns.n) },
      { key: "activeTrackers", label: "Active Trackers", value: Number(activeTrackers.n) },
      { key: "targetAchieved", label: "Target Achieved", value: counts.get("target_achieved") ?? 0 },
      { key: "stopLossHit", label: "Stop Loss Hit", value: counts.get("stop_loss_hit") ?? 0 },
    ];
  }

  const [totalJobs, byStatus] = await Promise.all([
    db8.orm.public.SwingAnalysisJob.aggregate((a) => ({ n: a.count() })),
    db8.orm.public.SwingSignal.groupBy("status").aggregate((a) => ({ n: a.count() })),
  ]);
  const counts = statusCounts(byStatus);
  return [
    { key: "totalJobs", label: "Total Jobs", value: Number(totalJobs.n) },
    {
      key: "activeSignals",
      label: "Active Signals",
      value: (counts.get("active") ?? 0) + (counts.get("tracking") ?? 0),
    },
    { key: "targetAchieved", label: "Target Achieved", value: counts.get("target_achieved") ?? 0 },
    { key: "stopLossHit", label: "Stop Loss Hit", value: counts.get("stop_loss_hit") ?? 0 },
    { key: "expired", label: "Expired", value: counts.get("expired") ?? 0 },
  ];
}

export interface SeriesResult {
  series: SeriesPoint[];
  seriesKind: "daily-transitions" | "swing-cohort";
  attribution: "aggregate" | "window-approximate";
  window?: { paramSetId: string; from: string; to: string | null };
  status: "ok" | "insufficient-data";
  reason?: string;
}

/**
 * IST-day series. Daily = runs + status transitions. Swing = CURRENT status of
 * signals posted that day (a cohort, not transitions) and is labeled as such.
 */
export async function getSeries(
  scope: TuningScope,
  days: number,
  now: Date = new Date(),
): Promise<SeriesResult> {
  const boundedDays = Math.min(Math.max(Math.trunc(days) || 30, 1), 365);
  const { keys, from } = istDayWindow(now, boundedDays);
  const attribution = await activeWindow(scope);

  if (scope === "daily") {
    const [runs, history] = await Promise.all([
      db8.orm.public.DailyRecommendationRun
        .where((r) => r.runDate.gte(from))
        .select("runDate")
        .orderBy((r) => r.runDate.asc())
        .limit(MAX_SERIES_ROWS)
        .all(),
      db8.orm.public.RecommendationStatusHistory
        .where((h) => h.createdAt.gte(from))
        .where((h) => h.newStatus.in(["target_achieved", "stop_loss_hit"]))
        .select("createdAt", "newStatus")
        .orderBy((h) => h.createdAt.asc())
        .limit(MAX_SERIES_ROWS)
        .all(),
    ]);

    const buckets = new Map<string, SeriesPoint>(
      keys.map((date) => [date, { date, runs: 0, targetHit: 0, stopHit: 0 }]),
    );
    for (const run of runs) {
      const bucket = buckets.get(istDayKey(new Date(run.runDate)));
      if (bucket) bucket.runs = (bucket.runs ?? 0) + 1;
    }
    for (const row of history) {
      const bucket = buckets.get(istDayKey(new Date(row.createdAt)));
      if (!bucket) continue;
      if (row.newStatus === "target_achieved") bucket.targetHit = (bucket.targetHit ?? 0) + 1;
      else if (row.newStatus === "stop_loss_hit") bucket.stopHit = (bucket.stopHit ?? 0) + 1;
    }
    return withSeriesResult([...buckets.values()], "daily-transitions", attribution);
  }

  const signals = await db8.orm.public.SwingSignal
    .where((s) => s.postedAt.gte(from))
    .select("postedAt", "status")
    .orderBy((s) => s.postedAt.asc())
    .limit(MAX_SERIES_ROWS)
    .all();

  const buckets = new Map<string, SeriesPoint>(
    keys.map((date) => [date, { date, active: 0, targetHit: 0, stopHit: 0, expired: 0 }]),
  );
  for (const signal of signals) {
    const bucket = buckets.get(istDayKey(new Date(signal.postedAt)));
    if (!bucket) continue;
    const status = String(signal.status);
    if (status === "target_achieved") bucket.targetHit = (bucket.targetHit ?? 0) + 1;
    else if (status === "stop_loss_hit") bucket.stopHit = (bucket.stopHit ?? 0) + 1;
    else if (status === "expired") bucket.expired = (bucket.expired ?? 0) + 1;
    else if (status === "active" || status === "tracking") bucket.active = (bucket.active ?? 0) + 1;
  }
  return withSeriesResult([...buckets.values()], "swing-cohort", attribution);
}

function withSeriesResult(
  series: SeriesPoint[],
  seriesKind: SeriesResult["seriesKind"],
  attribution: Pick<SeriesResult, "attribution" | "window">,
): SeriesResult {
  for (const point of series) {
    const hits = (point.targetHit ?? 0) + (point.stopHit ?? 0);
    if (hits > 0) point.hitRate = (point.targetHit ?? 0) / hits;
  }
  const hasData = series.some(
    (p) =>
      (p.runs ?? 0) + (p.active ?? 0) + (p.targetHit ?? 0) + (p.stopHit ?? 0) + (p.expired ?? 0) >
      0,
  );
  return {
    series,
    seriesKind,
    ...attribution,
    status: hasData ? "ok" : "insufficient-data",
    ...(hasData ? {} : { reason: "No recorded activity in this window." }),
  };
}

export interface DrilldownInput {
  scope: TuningScope;
  status?: string;
  /** Applied to row `createdAt` (both scopes). */
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

function finiteOrNull(value: unknown): number | null {
  const n = value == null ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
}

function isoOrNull(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** One bounded, paginated page of detailed rows for a scope + filters. */
export async function getDrilldown(input: DrilldownInput): Promise<DrilldownResponse> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), MAX_DRILLDOWN_LIMIT);
  const offset = Math.max(Math.trunc(input.offset ?? 0), 0);
  // "active" is a status GROUP on the cards (active + legacy tracking);
  // every other status stays an exact match.
  const status = input.status;
  const statusGroup = status === "active" ? ["active", "tracking"] : null;

  if (input.scope === "daily") {
    let base = db8.orm.public.RecommendationTracker;
    if (statusGroup) base = base.where((r) => r.status.in(statusGroup));
    else if (status) base = base.where((r) => r.status.eq(status));
    if (input.from) base = base.where((r) => r.createdAt.gte(input.from!));
    if (input.to) base = base.where((r) => r.createdAt.lte(input.to!));
    const [total, rows] = await Promise.all([
      base.aggregate((a) => ({ n: a.count() })),
      base
        .select(
          "id",
          "symbol",
          "status",
          "entryPrice",
          "currentPrice",
          "targetPrice",
          "stopLoss",
          "confidence",
          "analysisMode",
          "lastCheckedAt",
          "createdAt",
        )
        .orderBy((r) => r.createdAt.desc())
        .limit(limit)
        .offset(offset)
        .all(),
    ]);
    const mapped: DrilldownRow[] = rows.map((row) => {
      const entry = finiteOrNull(row.entryPrice);
      const current = finiteOrNull(row.currentPrice);
      const returnPercent =
        entry != null && entry > 0 && current != null ? round2(((current - entry) / entry) * 100) : null;
      return {
        id: String(row.id),
        symbol: String(row.symbol),
        status: String(row.status),
        entryPrice: entry,
        currentPrice: current,
        targetPrice: finiteOrNull(row.targetPrice),
        stopLoss: finiteOrNull(row.stopLoss),
        returnPercent,
        confidence: finiteOrNull(row.confidence),
        analysisMode: row.analysisMode == null ? null : String(row.analysisMode),
        lastCheckedAt: isoOrNull(row.lastCheckedAt),
        createdAt: isoOrNull(row.createdAt) ?? "",
      };
    });
    const count = Number(total.n ?? 0);
    return { scope: "daily", rows: mapped, total: count, limit, offset, hasMore: offset + mapped.length < count };
  }

  let base = db8.orm.public.SwingSignal;
  if (statusGroup) base = base.where((s) => s.status.in(statusGroup));
  else if (status) base = base.where((s) => s.status.eq(status));
  if (input.from) base = base.where((s) => s.createdAt.gte(input.from!));
  if (input.to) base = base.where((s) => s.createdAt.lte(input.to!));
  const [total, rows] = await Promise.all([
    base.aggregate((a) => ({ n: a.count() })),
    base
      .select(
        "id",
        "symbol",
        "status",
        "price",
        "currentPrice",
        "targetPrice",
        "stopLoss",
        "returnPercent",
        "confidence",
        "analysisMode",
        "lastCheckedAt",
        "createdAt",
      )
      .orderBy((s) => s.createdAt.desc())
      .limit(limit)
      .offset(offset)
      .all(),
  ]);
  const mapped: DrilldownRow[] = rows.map((row) => ({
    id: String(row.id),
    symbol: String(row.symbol),
    status: String(row.status),
    entryPrice: finiteOrNull(row.price),
    currentPrice: finiteOrNull(row.currentPrice),
    targetPrice: finiteOrNull(row.targetPrice),
    stopLoss: finiteOrNull(row.stopLoss),
    returnPercent: finiteOrNull(row.returnPercent),
    confidence: finiteOrNull(row.confidence),
    analysisMode: row.analysisMode == null ? null : String(row.analysisMode),
    lastCheckedAt: isoOrNull(row.lastCheckedAt),
    createdAt: isoOrNull(row.createdAt) ?? "",
  }));
  const count = Number(total.n ?? 0);
  return { scope: "swing", rows: mapped, total: count, limit, offset, hasMore: offset + mapped.length < count };
}
