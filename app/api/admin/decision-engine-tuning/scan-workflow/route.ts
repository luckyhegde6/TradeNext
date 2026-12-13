// app/api/admin/decision-engine-tuning/scan-workflow/route.ts
// Spec 56: the Decision Engine scan workflow.
//
// GET  /scan-workflow           four engine templates (window guard) + recent runs
// GET  /scan-workflow?engine=…  latest run + per-symbol results for one engine
// GET  /scan-workflow?runId=…   one run + its per-symbol results (drilldown)
// POST /scan-workflow           { action: "run", engineIds }
//                               { action: "predict", runId, symbols }
//                               { action: "publish", runId, symbols, reason, confirm: true }
//
// Runs go through the existing unified Chartink source chain
// (chartink_db -> chartink_live -> TradingView fallback), and every execution is
// persisted in the existing ChartinkScreenerRun/Result tables. Predictions and
// the publish ledger live in ChartinkScreenerResult.raw (no schema change).
// Publishing writes active StockRecommendation rows + ONE manual
// DailyRecommendationRun + ONE Telegram broadcast, and never double-sends.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { db8 } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import type { InputJsonValue } from "@/lib/json-types";
import { requireAdmin, type AdminSession } from "@/lib/services/decision-engine-tuning/http";
import {
  getChartinkCategories,
  getChartinkTemplate,
  getChartinkTemplates,
  type ChartinkTemplate,
} from "@/lib/services/chartinkTemplates";
import {
  completeChartinkRun,
  failChartinkRun,
  insertChartinkRunResults,
  startChartinkRun,
  upsertChartinkScreener,
  type ChartinkCapturedRow,
} from "@/lib/services/chartinkScreenerService";
import {
  runChartinkScreenerById,
  type ScreenerSource,
} from "@/lib/services/chartinkUnifiedScreenerService";
import type { ChartinkStock } from "@/lib/services/chartinkService";
import { broadcastToSubscribers } from "@/lib/services/telegramBotService";
import { escapeMarkdown } from "@/lib/services/market-scan/posting";
import {
  fetchBarsForSymbols,
  MAX_PREDICT_SYMBOLS,
  predictScanSymbol,
  type ScanPredictionResult,
  type ScanPredictionStatus,
} from "@/lib/services/decision-engine-tuning/scanPrediction";

export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface EngineWindow {
  /** Human label for the allowed scan window (IST). */
  label: string;
  /** Allowed [start, end) minutes since IST midnight. */
  ranges: Array<[number, number]>;
}

interface EngineEntry {
  template: ChartinkTemplate;
  window: EngineWindow;
}

interface RunSummary {
  id: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  counts: { screeners: number; rows: number };
  error: string | null;
}

type EngineStatus = "completed" | "failed" | "rejected";

interface EngineOutcome {
  engineId: string;
  name: string;
  status: EngineStatus;
  runId: string | null;
  count: number;
  source: ScreenerSource | null;
  symbols: Array<{ symbol: string; close: number; changePercent: number }>;
  error: string | null;
  warning: string | null;
}

/** A prediction persisted under ChartinkScreenerResult.raw.prediction. */
interface StoredPrediction {
  status: ScanPredictionStatus;
  recommendation: "BUY" | "SELL" | null;
  targetPrice: number | null;
  stopLoss: number | null;
  confidence: number | null;
  analysisMode: string;
  price: number | null;
  reason?: string;
  predictedAt?: string;
}

interface PredictOutcome extends ScanPredictionResult {
  symbol: string;
}

type PublishStatus = "published" | "skipped" | "failed";

interface PublishOutcome {
  symbol: string;
  status: PublishStatus;
  message: string;
  recommendationId?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const IST_OFFSET_MIN = 330;
const RECENT_RUNS = 5;
const DETAIL_ROW_LIMIT = 500;
const PREDICTION_MODE = "Prediction Targets";
const PREDICTION_STATUSES = new Set<ScanPredictionStatus>(["ready", "reduced", "unavailable"]);

/**
 * Scan windows from the visual spec (IST minutes since midnight):
 *   Swing BUY   09:30 confirmation or 15:15 close  -> 09:30-10:00, 15:00-15:30
 *   Swing SELL  15:15                              -> 15:00-15:30
 *   Intraday SHORT 09:30-11:30 only                -> 09:30-11:30
 *   BTST BUY    15:15 exit next morning            -> 15:00-15:30
 * Outside the window a run is rejected (never forced).
 */
const ENGINE_WINDOWS: Record<string, EngineWindow> = {
  ENGINE_SWING_BUY: {
    label: "09:30–10:00 or 15:00–15:30 IST",
    ranges: [
      [570, 600],
      [900, 930],
    ],
  },
  ENGINE_SWING_SELL: { label: "15:00–15:30 IST", ranges: [[900, 930]] },
  ENGINE_INTRADAY_SHORT: { label: "09:30–11:30 IST", ranges: [[570, 690]] },
  ENGINE_BTST_BUY: { label: "15:00–15:30 IST", ranges: [[900, 930]] },
};

const DEFAULT_WINDOW: EngineWindow = { label: "Any time", ranges: [[0, 1440]] };

const CHARTINK_419_HINT =
  "Server-side Chartink scans can be rejected with HTTP 419 (Chartink session required).";

// ---------------------------------------------------------------------------
// Time-window guard (IST = UTC+05:30, no DST)
// ---------------------------------------------------------------------------

function istParts(now: Date): { weekday: number; minutes: number; hhmm: string } {
  const shifted = new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
  const hours = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    weekday: shifted.getUTCDay(),
    minutes: hours * 60 + minutes,
    hhmm: `${pad(hours)}:${pad(minutes)}`,
  };
}

function checkEngineWindow(
  engineName: string,
  now: Date,
): { allowed: boolean; windowLabel: string; reason: string | null } {
  const window = ENGINE_WINDOWS[engineName] ?? DEFAULT_WINDOW;
  const { weekday, minutes, hhmm } = istParts(now);

  if (weekday === 0 || weekday === 6) {
    return {
      allowed: false,
      windowLabel: window.label,
      reason: `NSE is closed on ${weekday === 0 ? "Sunday" : "Saturday"} (${hhmm} IST).`,
    };
  }

  const allowed = window.ranges.some(([start, end]) => minutes >= start && minutes < end);
  return {
    allowed,
    windowLabel: window.label,
    reason: allowed
      ? null
      : `Outside the ${engineName} scan window (${window.label}); it is ${hhmm} IST. Runs outside the window are rejected, not forced.`,
  };
}

function getEngines(): EngineEntry[] {
  return getChartinkTemplates("decision-engines").map((template) => ({
    template,
    window: ENGINE_WINDOWS[template.name] ?? DEFAULT_WINDOW,
  }));
}

// ---------------------------------------------------------------------------
// Serialisation helpers
// ---------------------------------------------------------------------------

function toIso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toNumber(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Plain-object view of an arbitrary JSON value (never throws). */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Defensive read of the persisted prediction (raw JSON is untrusted). */
function readPrediction(raw: unknown): StoredPrediction | null {
  const prediction = asRecord(asRecord(raw).prediction);
  const status = prediction.status;
  if (typeof status !== "string" || !PREDICTION_STATUSES.has(status as ScanPredictionStatus)) {
    return null;
  }
  const recommendation =
    prediction.recommendation === "BUY" || prediction.recommendation === "SELL"
      ? prediction.recommendation
      : null;
  return {
    status: status as ScanPredictionStatus,
    recommendation,
    targetPrice: finite(prediction.targetPrice),
    stopLoss: finite(prediction.stopLoss),
    confidence: finite(prediction.confidence),
    analysisMode:
      typeof prediction.analysisMode === "string" ? prediction.analysisMode : PREDICTION_MODE,
    price: finite(prediction.price),
    reason: typeof prediction.reason === "string" ? prediction.reason : undefined,
    predictedAt: typeof prediction.predictedAt === "string" ? prediction.predictedAt : undefined,
  };
}

function readPublishedAt(raw: unknown): string | null {
  const value = asRecord(raw).publishedAt;
  return typeof value === "string" ? value : null;
}

function uniqueRequested(symbols: string[]): string[] {
  return [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(
    0,
    MAX_PREDICT_SYMBOLS,
  );
}

interface RunRow {
  id: string;
  status: string;
  startedAt: Date | string;
  finishedAt: Date | string | null;
  screenersRun: number;
  rowsInserted: number;
  error: string | null;
}

function summarizeRun(run: RunRow): RunSummary {
  return {
    id: run.id,
    status: run.status,
    startedAt: toIso(run.startedAt),
    finishedAt: toIso(run.finishedAt),
    counts: { screeners: run.screenersRun, rows: run.rowsInserted },
    error: run.error ?? null,
  };
}

async function getRecentRuns(screenerId: string): Promise<RunSummary[]> {
  const runs = await db8.orm.public.ChartinkScreenerRun
    .where((run) => run.results.some((result) => result.screenerId.eq(screenerId)))
    .orderBy((run) => run.startedAt.desc())
    .limit(RECENT_RUNS)
    .select("id", "status", "startedAt", "finishedAt", "screenersRun", "rowsInserted", "error")
    .all();
  return runs.map(summarizeRun);
}

// ---------------------------------------------------------------------------
// GET
// ---------------------------------------------------------------------------

async function getRunDetail(runId: string): Promise<NextResponse> {
  const run = await db8.orm.public.ChartinkScreenerRun.where({ id: runId }).first();
  if (!run) {
    return NextResponse.json({ success: false, error: "Run not found" }, { status: 404 });
  }

  const rows = await db8.orm.public.ChartinkScreenerResult
    .where({ runId })
    .orderBy((row) => row.symbol.asc())
    .limit(DETAIL_ROW_LIMIT)
    .select(
      "id",
      "screenerId",
      "symbol",
      "name",
      "close",
      "changePercent",
      "volume",
      "capturedAt",
      "raw",
    )
    .all();

  return NextResponse.json({
    success: true,
    data: {
      run: summarizeRun(run),
      results: rows.map((row) => ({
        id: row.id,
        screenerId: row.screenerId,
        symbol: row.symbol,
        name: row.name ?? null,
        close: toNumber(row.close),
        changePercent: toNumber(row.changePercent),
        volume: toNumber(row.volume),
        capturedAt: toIso(row.capturedAt),
        prediction: readPrediction(row.raw),
        publishedAt: readPublishedAt(row.raw),
      })),
      total: rows.length,
      limit: DETAIL_ROW_LIMIT,
    },
  });
}

/** Latest persisted run for one engine, or an explicit empty payload. */
async function getLatestRunForEngine(engineId: string): Promise<NextResponse> {
  const run = await db8.orm.public.ChartinkScreenerRun
    .where((run) => run.results.some((result) => result.screenerId.eq(engineId)))
    .orderBy((run) => run.startedAt.desc())
    .first();
  if (!run) return NextResponse.json({ success: true, data: null });
  return getRunDetail(run.id);
}

export async function GET(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const params = new URL(req.url).searchParams;
  const runId = params.get("runId");
  const engineId = params.get("engine");

  try {
    if (runId) return await getRunDetail(runId);
    if (engineId) return await getLatestRunForEngine(engineId);

    const now = new Date();
    const engines = await Promise.all(
      getEngines().map(async ({ template, window }) => {
        const windowCheck = checkEngineWindow(template.name, now);
        return {
          id: template.id,
          name: template.name,
          url: template.url,
          hasClause: Boolean(template.scanClause),
          marketGuard: {
            windowLabel: window.label,
            allowedNow: windowCheck.allowed,
            reason: windowCheck.reason,
          },
          recentRuns: await getRecentRuns(template.id),
        };
      }),
    );

    return NextResponse.json({
      success: true,
      data: { engines, generatedAt: now.toISOString() },
    });
  } catch (error) {
    logger.error({
      msg: "Decision engine scan workflow read failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
  }
}

// ---------------------------------------------------------------------------
// POST
// ---------------------------------------------------------------------------

const runActionSchema = z
  .object({
    action: z.literal("run"),
    engineIds: z.array(z.string().min(1)).min(1).max(4),
  })
  .strict();

const predictActionSchema = z
  .object({
    action: z.literal("predict"),
    runId: z.string().min(1),
    symbols: z.array(z.string().trim().min(1)).min(1).max(MAX_PREDICT_SYMBOLS),
  })
  .strict();

const publishActionSchema = z
  .object({
    action: z.literal("publish"),
    runId: z.string().min(1),
    symbols: z.array(z.string().trim().min(1)).min(1).max(MAX_PREDICT_SYMBOLS),
    reason: z.string().trim().min(1).max(500),
    // Publishing is always an explicit, confirmed admin action (no force field).
    confirm: z.literal(true),
  })
  .strict();

// No `force` field is accepted anywhere: an out-of-window run is rejected.
const postSchema = z.discriminatedUnion("action", [
  runActionSchema,
  predictActionSchema,
  publishActionSchema,
]);

function sourceWarning(source: ScreenerSource, warning?: string): string | null {
  if (source === "tradingview") {
    return [
      "Live Chartink scan did not return results; the TradingView fallback was used.",
      CHARTINK_419_HINT,
      warning,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (source === "chartink_db") {
    return "Served from fresh captured Chartink rows in the DB (no live Chartink call).";
  }
  return warning ?? null;
}

function toCapturedRows(stocks: ChartinkStock[], source: ScreenerSource): ChartinkCapturedRow[] {
  const rows: ChartinkCapturedRow[] = [];
  for (const stock of stocks) {
    const symbol = String(stock.nse_script_code ?? "").trim().toUpperCase();
    if (!symbol) continue;
    const tvRow = stock._tvRow;
    const raw: Record<string, unknown> =
      tvRow && typeof tvRow === "object" ? { ...(tvRow as Record<string, unknown>) } : {};
    raw.source = source;
    rows.push({
      symbol,
      name: stock.name ? String(stock.name) : undefined,
      close: Number(stock.close ?? 0),
      changePercent: Number(stock.pChange ?? 0),
      volume: Number(stock.volume ?? 0),
      raw,
    });
  }
  return rows;
}

async function runEngine(engine: EngineEntry, now: Date): Promise<EngineOutcome> {
  const template = engine.template;
  const base: EngineOutcome = {
    engineId: template.id,
    name: template.name,
    status: "rejected",
    runId: null,
    count: 0,
    source: null,
    symbols: [],
    error: null,
    warning: null,
  };

  const windowCheck = checkEngineWindow(template.name, now);
  if (!windowCheck.allowed) {
    return { ...base, error: windowCheck.reason };
  }
  if (!template.scanClause) {
    return { ...base, status: "failed", error: `No scan clause configured for ${template.name}.` };
  }

  let runId: string | null = null;
  try {
    const categoryName =
      getChartinkCategories().find((c) => c.id === template.categoryId)?.name ?? template.categoryId;
    // The result table has an FK to ChartinkScreener: ensure the definition row.
    await upsertChartinkScreener(template, categoryName);
    runId = await startChartinkRun();

    const scan = await runChartinkScreenerById(template.id, {
      forceRefresh: true,
      tvFallbackLimit: 100,
    });
    const warning = sourceWarning(scan.source, scan.warning);
    const rows = toCapturedRows(scan.stocks, scan.source);

    if (rows.length === 0) {
      const reason = scan.warning ?? `No stocks returned (source: ${scan.source}).`;
      await failChartinkRun(runId, reason);
      return { ...base, status: "failed", runId, source: scan.source, error: reason, warning };
    }

    await insertChartinkRunResults(runId, template.id, rows);
    await completeChartinkRun(runId, 1, rows.length);
    if (warning) {
      // ChartinkScreenerRun has no warning column; keep the source note on the
      // run so the drilldown can show it without faking a failure status.
      await db8.orm.public.ChartinkScreenerRun.where({ id: runId }).update({ error: warning });
    }

    return {
      ...base,
      status: "completed",
      runId,
      count: rows.length,
      source: scan.source,
      symbols: rows.map((row) => ({
        symbol: row.symbol,
        close: row.close,
        changePercent: row.changePercent,
      })),
      warning,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (runId) {
      await failChartinkRun(runId, message).catch((failure: unknown) =>
        logger.error({
          msg: "Failed to mark scan run failed",
          runId,
          error: failure instanceof Error ? failure.message : String(failure),
        }),
      );
    }
    logger.error({ msg: "Decision engine scan failed", engineId: template.id, error: message });
    return { ...base, status: "failed", runId, error: message };
  }
}

async function handleRun(engineIds: string[]): Promise<NextResponse> {
  const byId = new Map(getEngines().map((engine) => [engine.template.id, engine]));
  const requested = [...new Set(engineIds)];
  const unknown = requested.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    return NextResponse.json(
      { success: false, error: `Unknown engine id(s): ${unknown.join(", ")}` },
      { status: 400 },
    );
  }

  const now = new Date();
  const outcomes: EngineOutcome[] = [];
  // Sequential on purpose: Chartink rate limits and per-run persistence.
  for (const id of requested) {
    outcomes.push(await runEngine(byId.get(id)!, now));
  }

  return NextResponse.json({ success: true, data: { startedAt: now.toISOString(), outcomes } });
}

interface ScanResultRow {
  id: string;
  screenerId: string;
  symbol: string;
  name?: string | null;
  close: unknown;
  changePercent: unknown;
  raw: unknown;
}

/** One row per symbol: prefer the row that carries a usable price. */
function bestRowBySymbol(rows: ScanResultRow[]): Map<string, ScanResultRow> {
  const map = new Map<string, ScanResultRow>();
  for (const row of rows) {
    const current = map.get(row.symbol);
    if (!current || (toNumber(current.close) == null && toNumber(row.close) != null)) {
      map.set(row.symbol, row);
    }
  }
  return map;
}

async function loadRunRows(
  runId: string,
  symbols: string[],
): Promise<{ run: RunRow | null; rows: ScanResultRow[] }> {
  const run = await db8.orm.public.ChartinkScreenerRun.where({ id: runId }).first();
  if (!run) return { run: null, rows: [] };
  const rows = await db8.orm.public.ChartinkScreenerResult
    .where({ runId })
    .where((row) => row.symbol.in(symbols))
    .select("id", "screenerId", "symbol", "name", "close", "changePercent", "raw")
    .all();
  return { run, rows: rows as unknown as ScanResultRow[] };
}

async function handlePredict(runId: string, symbols: string[]): Promise<NextResponse> {
  const requested = uniqueRequested(symbols);
  const { run, rows } = await loadRunRows(runId, requested);
  if (!run) {
    return NextResponse.json({ success: false, error: "Run not found" }, { status: 404 });
  }

  const bySymbol = bestRowBySymbol(rows);
  const barsBySymbol = await fetchBarsForSymbols(requested);

  const outcomes: PredictOutcome[] = [];
  for (const symbol of requested) {
    const row = bySymbol.get(symbol);
    if (!row) {
      outcomes.push({
        symbol,
        status: "unavailable",
        recommendation: null,
        targetPrice: null,
        stopLoss: null,
        confidence: null,
        analysisMode: PREDICTION_MODE,
        price: null,
        reason: "Not in this run",
      });
      continue;
    }

    const engineName = getChartinkTemplate(row.screenerId)?.name ?? row.screenerId;
    const prediction = predictScanSymbol({
      symbol,
      engineName,
      ltp: toNumber(row.close),
      pChange: toNumber(row.changePercent),
      bars: barsBySymbol.get(symbol) ?? [],
    });

    const predictedAt = new Date().toISOString();
    await db8.orm.public.ChartinkScreenerResult.where({ id: row.id }).update({
      raw: {
        ...asRecord(row.raw),
        prediction: { ...prediction, predictedAt },
        predictedAt,
      } as unknown as InputJsonValue,
    });

    outcomes.push({ symbol, ...prediction });
  }

  return NextResponse.json({ success: true, data: { runId, outcomes } });
}

interface Publishable {
  row: ScanResultRow;
  prediction: StoredPrediction;
}

/** Find-then-write: StockRecommendation has no unique key on symbol. */
async function upsertActiveRecommendation(
  client: { orm: typeof db8.orm },
  input: { row: ScanResultRow; prediction: StoredPrediction; adminId: number | null },
): Promise<string> {
  const { row, prediction, adminId } = input;
  const analysis = [
    `Decision engine scan run ${row.screenerId}`,
    `prediction ${prediction.status}`,
    `target ₹${prediction.targetPrice?.toFixed(2) ?? "n/a"}`,
    `SL ₹${prediction.stopLoss?.toFixed(2) ?? "n/a"}`,
  ].join(" · ");
  const data = {
    symbol: row.symbol,
    recommendation: prediction.recommendation ?? "HOLD",
    targetPrice: prediction.targetPrice != null ? prediction.targetPrice.toFixed(2) : null,
    analysis,
    isActive: true,
    createdBy: adminId,
  };

  const existing = await client.orm.public.StockRecommendation.where({
    symbol: data.symbol,
    isActive: true,
  })
    .orderBy((r) => r.createdAt.desc())
    .first();

  if (existing) {
    await client.orm.public.StockRecommendation.where({ id: existing.id }).update(data);
    return existing.id;
  }
  const created = await client.orm.public.StockRecommendation.create(data);
  return created.id;
}

const MAX_TELEGRAM_CHARS = 3500;

function buildPublishBroadcast(input: {
  reason: string;
  picks: Array<{
    symbol: string;
    recommendation: string;
    targetPrice: number | null;
    stopLoss: number | null;
  }>;
}): string {
  const lines = [`📊 Decision Engine Scan picks`, `Reason: ${escapeMarkdown(input.reason)}`, ""];
  let truncated = 0;
  for (let i = 0; i < input.picks.length; i++) {
    const pick = input.picks[i];
    const line = `• ${escapeMarkdown(pick.symbol)} ${pick.recommendation} · target ${
      pick.targetPrice == null ? "n/a" : `₹${pick.targetPrice.toFixed(2)}`
    } · SL ${pick.stopLoss == null ? "n/a" : `₹${pick.stopLoss.toFixed(2)}`}`;
    if (lines.join("\n").length + line.length + 1 > MAX_TELEGRAM_CHARS) {
      truncated = input.picks.length - i;
      break;
    }
    lines.push(line);
  }
  if (truncated > 0) lines.push(`…and ${truncated} more`);
  return lines.join("\n");
}

async function handlePublish(input: {
  runId: string;
  symbols: string[];
  reason: string;
  session: AdminSession;
}): Promise<NextResponse> {
  const requested = uniqueRequested(input.symbols);
  const { run, rows } = await loadRunRows(input.runId, requested);
  if (!run) {
    return NextResponse.json({ success: false, error: "Run not found" }, { status: 404 });
  }

  const bySymbol = bestRowBySymbol(rows);
  const outcomes: PublishOutcome[] = [];
  const publishable: Publishable[] = [];

  for (const symbol of requested) {
    const row = bySymbol.get(symbol);
    if (!row) {
      outcomes.push({ symbol, status: "skipped", message: "Not in this run" });
      continue;
    }
    if (readPublishedAt(row.raw)) {
      outcomes.push({ symbol, status: "skipped", message: "Already published" });
      continue;
    }
    const prediction = readPrediction(row.raw);
    if (
      !prediction ||
      prediction.status === "unavailable" ||
      prediction.targetPrice == null ||
      !prediction.recommendation
    ) {
      outcomes.push({ symbol, status: "skipped", message: "No prediction target" });
      continue;
    }
    publishable.push({ row, prediction });
  }

  if (publishable.length === 0) {
    return NextResponse.json({
      success: true,
      data: { runId: null, telegramSent: 0, outcomes },
    });
  }

  const startedAt = Date.now();
  const publishedAt = new Date();
  const symbolsToPublish = publishable.map(({ row }) => row.symbol);
  const adminId = input.session.adminId || null;

  // shortcut: two concurrent confirmed publishes can both read unpublished
  // rows; the raw flag makes sequential retries idempotent. Upgrade with a
  // DB-level claim if concurrent admins become real.
  const dailyRunId = await db8.transaction(async (tx) => {
    const recommendationIds = new Map<string, string>();
    for (const { row, prediction } of publishable) {
      recommendationIds.set(
        row.symbol,
        await upsertActiveRecommendation(tx, { row, prediction, adminId }),
      );
    }

    // Today's Picks (`getLatestRecommendations`) only surfaces runs with
    // `aiProcessed > 0`; these rows carry technical Prediction Targets, so the
    // counter mirrors the published rows and metadata records the provenance.
    const dailyRun = await tx.orm.public.DailyRecommendationRun.create({
      runDate: new Date(),
      status: "completed",
      triggeredBy: "admin_scan",
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: publishable.length,
      uniqueStocks: publishable.length,
      aiProcessed: publishable.length,
      aiFailed: 0,
      executionTimeMs: Date.now() - startedAt,
      metadata: {
        source: "admin_scan",
        scanRunId: input.runId,
        reason: input.reason,
        symbols: symbolsToPublish,
        manual: true,
        ai: false,
      },
      completedAt: new Date(),
    });

    for (const { row, prediction } of publishable) {
      await tx.orm.public.DailyRecommendationStock.create({
        runId: dailyRun.id,
        symbol: row.symbol,
        price: toNumber(row.close) ?? prediction.price ?? prediction.targetPrice ?? 0,
        change: null,
        changePercent: toNumber(row.changePercent),
        screenerAttribution: [`decision_engine:${row.screenerId}`, `prediction:${prediction.status}`],
        screenerCount: 1,
        aiRecommendation: prediction.recommendation,
        confidence: prediction.confidence,
        targetPrice: prediction.targetPrice,
        stopLoss: prediction.stopLoss,
        timeHorizon: "short",
        analysisMode: prediction.analysisMode || PREDICTION_MODE,
        reasoning: `${input.reason} (decision engine scan ${input.runId})`,
        aiTokensUsed: 0,
        aiExecutionMs: 0,
        aiSuccess: false,
      });
    }

    for (const { row } of publishable) {
      await tx.orm.public.ChartinkScreenerResult.where({ id: row.id }).update({
        raw: {
          ...asRecord(row.raw),
          publishedAt: publishedAt.toISOString(),
          publishedRunId: dailyRun.id,
        } as unknown as InputJsonValue,
      });
    }

    for (const [symbol, recommendationId] of recommendationIds) {
      outcomes.push({ symbol, status: "published", message: "Published", recommendationId });
    }
    return dailyRun.id;
  });

  let telegramSent = 0;
  try {
    const message = buildPublishBroadcast({
      reason: input.reason,
      picks: publishable.map(({ row, prediction }) => ({
        symbol: row.symbol,
        recommendation: prediction.recommendation ?? "HOLD",
        targetPrice: prediction.targetPrice,
        stopLoss: prediction.stopLoss,
      })),
    });
    telegramSent = await broadcastToSubscribers("📊 Decision Engine Picks", message, {
      prependTitle: false,
      notificationType: "decision_engine_scan_post",
      source: "decision_engine_scan_publish",
      triggeredBy: `admin:${input.session.adminEmail ?? adminId ?? "unknown"}`,
      metadata: { dailyRunId, scanRunId: input.runId, symbols: symbolsToPublish },
    });
  } catch (e) {
    // Non-critical: the public surface is already written; the outbound ledger
    // records the failure and admins can resend from the notification console.
    logger.warn({
      msg: "[ScanWorkflow] Telegram broadcast failed after publish",
      dailyRunId,
      error: e instanceof Error ? e.message : String(e),
    });
  }

  await createAuditLog({
    userId: adminId ?? undefined,
    userEmail: input.session.adminEmail,
    action: "RECOMMENDATION_BROADCAST",
    resource: "decision_engine_scan",
    resourceId: input.runId,
    metadata: {
      action: "publish",
      dailyRunId,
      symbols: symbolsToPublish,
      reason: input.reason,
      telegramSent,
    },
  });

  logger.info({
    msg: "[ScanWorkflow] published",
    dailyRunId,
    symbols: symbolsToPublish.length,
    telegramSent,
  });

  return NextResponse.json({
    success: true,
    data: { runId: dailyRunId, telegramSent, outcomes },
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  try {
    switch (parsed.data.action) {
      case "run":
        return await handleRun(parsed.data.engineIds);
      case "predict":
        return await handlePredict(parsed.data.runId, parsed.data.symbols);
      case "publish":
        return await handlePublish({
          runId: parsed.data.runId,
          symbols: parsed.data.symbols,
          reason: parsed.data.reason,
          session: guard.session,
        });
    }
  } catch (error) {
    logger.error({
      msg: "Decision engine scan workflow action failed",
      action: parsed.data.action,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
  }
}
