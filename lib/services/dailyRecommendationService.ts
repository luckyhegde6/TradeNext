/**
 * Daily Recommendations Engine — Main orchestration service.
 *
 * Ties together the screener pipeline, AI analysis agent, circuit breaker,
 * performance monitoring, prediction tracking, and audit logging into a
 * single end-to-end daily recommendation flow.
 *
 * @module dailyRecommendationService
 * @version 3.3.0
 */

import { runChartinkUnifiedScreeners } from "./chartinkUnifiedScreenerService";
import type { ScreenerResult } from "./chartinkService";
import { exportDailyRecs } from "./googleSheets/exporter";
import type { DailyRecStockInput } from "./googleSheets/rows";
import {
  analyzeStocks,
  type StockAnalysisInput,
  type StockAnalysisResult,
} from "./ai/recommendation-agent";
import {
  calculateFallbackRecommendation,
  ANALYSIS_MODE_AI,
  ANALYSIS_MODE_PREDICTION,
} from "./ai/fallbackAnalysis";
import { loadConfig, hasValidConfig, type AIConfig, getDefaultConfig } from "./ai/config";
import { runAiConnectionTest } from "./ai/connectionTestService";
import { getRecommendationContext } from "./ai/recommendation-context";
import { getAICircuitBreaker, CircuitBreakerError } from "./ai/circuit-breaker";
import { getRecommendationMetrics } from "./ai/performance-monitor";
import { recordPrediction } from "./ai/prediction-tracker";
import {
  recordScreenerEvent,
  recordAIEvent,
  recordSystemEvent,
} from "./unifiedEventService";
import { recordMetric } from "./systemHealthService";
import {
  archiveRecommendations,
  expireStaleTrackers,
  splitTrackersForPromotion,
} from "./recommendationPerformanceService";
import { randomUUID } from "crypto";
import { createAuditLog } from "@/lib/audit";
import { recommendationsCache } from "@/lib/cache";
import { db8 } from "@/lib/prisma";
import { dynamicRawQuery } from "@/lib/db-raw";
import logger from "@/lib/logger";
import { isDbUnavailableError, isPlanLimitBreakerOpen } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";
import { calculateNextRun } from "@/lib/cron-parser";
import { getCronFrom } from "@/lib/services/timeCorrection";
import { RECOMMENDATION_CRON_NAME, RECOMMENDATION_CRON_EXPR } from "./recommendationCronService";

// ─── Types ───────────────────────────────────────────────────────────────

/** Summary returned after a daily recommendation run completes. */
export interface DailyRunResult {
  runId: string;
  totalScreeners: number;
  successfulScreeners: number;
  totalStocks: number;
  uniqueStocks: number;
  aiProcessed: number;
  aiFailed: number;
  executionTimeMs: number;
  stocks: { symbol: string; aiRecommendation: string; confidence: number }[];
}

/**
 * Result of the performance check cron job.
 *
 * Lifecycle (v3.5.0): tracking → target_achieved / stop_loss_hit → archived.
 * There is NO 30-day expiry anymore; target/SL hits are flags, not deletion
 * triggers. Aged trackers (≥ ARCHIVE_AFTER_DAYS) are snapshotted to
 * RecommendationArchive and hard-deleted inside this same run.
 */
export interface PerformanceCheckResult {
  checked: number;
  targetAchieved: number;
  stopLossHit: number;
  archived: number;
  executionTimeMs: number;
  /** Trackers with a fresh price written to the SQLite mirror. */
  updated?: number;
  /** Active trackers skipped because neither daily nor live price was available. */
  skippedNoPrice?: number;
}

/** The latest run with its stocks. */
export interface LatestRecommendations {
  run: RunWithStocks | null;
  stocks: StockWithTracker[];
  /**
   * The overall newest run row (id/runDate/status) regardless of stock count.
   * When the returned `run` is OLDER than this (a newer run failed with no
   * picks — v3.11.1 AI-unavailable behavior), clients show an "AI unavailable"
   * notice while still displaying the last good run's stocks.
   */
  latestRun?: { id: string; runDate: Date; status: string } | null;
  /**
   * v3.49.0 (Spec 29): ISO date of the most recent COMPLETED run with AI
   * verdicts (the run whose stocks are returned above), or null when no
   * successful run exists yet. Mirrors `run?.runDate` but is explicit so the
   * UI can compare it to the newest run on a failed day.
   */
  lastSuccessfulRunDate?: string | null;
}

/** Prisma DailyRecommendationRun with nested stocks. */
type RunWithStocks = Awaited<
  ReturnType<typeof db8.orm.public.DailyRecommendationRun.first>
> & {
  stocks: StockWithTracker[];
};

/** Prisma DailyRecommendationStock with nested tracker. */
type StockWithTracker = Awaited<
  ReturnType<typeof db8.orm.public.DailyRecommendationStock.first>
> & {
  tracker: Awaited<
    ReturnType<typeof db8.orm.public.RecommendationTracker.first>
  >;
};

// ─── Constants ───────────────────────────────────────────────────────────

/** Default target price multiplier (10% above entry). */
const DEFAULT_TARGET_MULTIPLIER = 1.1;

/** Default stop loss multiplier (5% below entry). */
const DEFAULT_STOP_LOSS_MULTIPLIER = 0.95;

/** Number of screeners in the daily pipeline. */
const TOTAL_SCREENER_COUNT = 7;

/**
 * Maximum unique stocks kept for AI analysis per run.
 *
 * The screeners can flag 600+ symbols; we sort by market cap (descending)
 * and keep only the top MAX_AI_STOCKS for AI analysis. After analysis,
 * we separate BUY/SELL from HOLDs and rank actionable picks by confidence
 * to select the top MAX_RECOMMENDED_STOCKS for Today's Picks.
 */
const MAX_AI_STOCKS = 100;

/**
 * Maximum actionable (BUY/SELL) stocks shown in Today's Picks.
 * HOLDs are stored in History/Performance but not shown in the main grid.
 */
const MAX_RECOMMENDED_STOCKS = 50;

/**
 * v3.36 / Spec 36 — last UTC day a daily-recommendations Telegram broadcast was
 * sent. Guards the completion-path broadcast against a same-day double fire
 * (missed-tick recovery run + catch-up retry of the same logical run).
 */
let lastDailyRecNoticeDay: string | null = null;

// ─── Main Orchestration ─────────────────────────────────────────────────

/**
 * Run the daily recommendation pipeline, optionally scoped to a single
 * checkpoint phase for serverless bounded execution (Spec 42).
 *
 * Phases:
 *   - coordinator: create run, run screeners, persist symbol snapshot
 *   - batch:       AI analysis for one bounded batch of stocks
 *   - finalizer:   rank, publish (Sheets/Telegram), invalidate cache, complete run
 *
 * When no `phase` is given, the full monolithic pipeline runs (backward
 * compatible for local/persistent-Node and admin manual runs).
 *
 * Checkpoint idempotency (no schema change — encoded in WorkerTask):
 *   - Coordinator: runId is the idempotency key; a completed run with the
 *     same runId is skipped.
 *   - Batch: parentTaskId + batchIndex + stockSlice — results are written
 *     exactly once; retries reuse completed rows.
 *   - Finalizer: runId — only runs when all batches are terminal; idempotent
 *     re-run is safe (existing per-day dedup guards).
 *
 * @param options.triggeredBy Source of this run: "system" (cron/scheduler) or "admin" (manual Run Now). Defaults to "system".
 * @param options.phase Checkpoint phase: "coordinator" | "batch" | "finalizer" (undefined = monolithic).
 * @param options.runId Run id (coordinator creates it; batch/finalizer use it).
 * @param options.batchIndex Batch index (0-based) for batch phase.
 * @param options.stockSlice Stock symbols for this batch (batch phase only).
 * @param options.parentTaskId Coordinator task id (batch/finalizer phases).
 * @param options.notifyAiUnavailable Whether to send the AI-unavailable Telegram notice.
 */
export async function runDailyRecommendations(
  options: {
    triggeredBy?: string;
    notifyAiUnavailable?: boolean;
    phase?: "coordinator" | "batch" | "finalizer";
    taskId?: string;
    runId?: string;
    batchIndex?: number;
    stockSlice?: string[];
    parentTaskId?: string;
  } = {},
): Promise<DailyRunResult> {
  const phase = options.phase;
  const taskId = options.taskId;

  // ─── Checkpoint phases (Spec 42 — serverless bounded execution) ────────

  if (phase === "coordinator") {
    return runCoordinatorPhase(options);
  }
  if (phase === "batch") {
    return runBatchPhase(options);
  }
  if (phase === "finalizer") {
    return runFinalizerPhase({ taskId, runId: options.runId });
  }

  // ─── Monolithic path (backward compatible) ─────────────────────────────

  const startTime = Date.now();
  const todayMidnight = getTodayMidnight();
  const triggeredBy = options.triggeredBy ?? "system";
  // v3.50.0 (Spec 30 follow-up): a catch-up run is a RETRY of a day whose
  // scheduled run already broadcast the "AI unavailable" heartbeat — re-sending
  // it per retry is what spammed Telegram (prod 2026-10-14/15). Default true so
  // the scheduled run (and every existing caller) keeps notifying exactly once.
  const notifyAiUnavailable = options.notifyAiUnavailable !== false;

  logger.info({ msg: "Daily recommendation run starting", triggeredBy });

  // 1. Create run record — SQLite mirror write-through (Plan 09 Phase 6).
  //    Prisma recommendation tables are now written ONLY by the 6h push
  //    sinks (lib/sqlitePushSinks); every job write lands in the mirror first.
  const sqlite = getSqliteFallback();
  if (!sqlite) {
    logger.warn({
      msg: "SQLite mirror unavailable — this run will not persist rows (Prisma writes are 6h-push-only)",
      triggeredBy,
    });
  }
  const runId = randomUUID();
  const runRow: Record<string, unknown> = {
    id: runId,
    status: "running",
    runDate: new Date(),
    triggeredBy,
    createdAt: new Date(),
  };
  sqlite?.upsertDailyRecommendationRun(runRow);
  // Minimal run object — downstream (events/audit/metrics/cache) needs .id only
  const run = { id: runId, status: "running" as const };

  try {
    // 2. Record start event
    await recordScreenerEvent(
      "run_start",
      `Daily recommendation run started [${run.id}]`,
      { runId: run.id, triggeredBy },
    );

    // Audit: screener run started
    await createAuditLog({
      action: "SCREENER_RUN_START",
      resource: "daily_recommendation",
      resourceId: run.id,
      metadata: { runId: run.id, triggerSource: triggeredBy },
    });

    // 3. Run all screeners (Chartink 117 registry primary → TradingView fallback).
    //    Swing-tab scans are a separate category — excluded so they don't change
    //    Today's Picks composition (the Swing tab runs them via its own route).
    const screenerResults = await runChartinkUnifiedScreeners({
      forceRefresh: true,
      excludeCategoryIds: ["swing"],
    });

    // 4. Compute screener stats (from the FULL result set, before capping)
    const successfulScreenerNames = new Set(
      screenerResults.flatMap((s) => s.screenerNames),
    );
    const totalRawHits = screenerResults.reduce(
      (sum, s) => sum + (s.screenerCount || 0),
      0,
    );

    // 5. Select top stocks by market cap for AI analysis
    const rankedResults = selectTopByMarketCap(screenerResults, MAX_AI_STOCKS);

    // 6 & 7. Persist trackers + stock entries (SQLite mirror write-through,
    // Plan 09 Phase 6 — Prisma only via the 6h push sinks).
    const stockEntries: StockAnalysisInput[] = [];

    // v3.12.0 stage log: the prod 8715fd51 hang sat SILENT between the cap log
    // and the AI pre-flight — DB writes (findMany/createMany/update) through a
    // stalled Accelerate connection logged nothing for 16 min. Stage logs make
    // any future wedge point to the exact query that hung.
    logger.info({
      msg: "Persisting screener results",
      uniqueStocks: rankedResults.length,
      runId: run.id,
    });

    // Pre-fetch existing trackers — mirror-first full rows (Plan 09 Phase 6).
    // The mirror may be cold for these symbols on the first run after this
    // write model deploys (Prisma rows predate the mirror): backfill missing
    // symbols from Prisma and seed the mirror so writes stay in one place.
    // NSE symbols are uppercase; keys are compared case-insensitively.
    const symbols = rankedResults.map(r => r.symbol);
    let existingTrackers: Array<Record<string, unknown>> =
      sqlite?.getRecommendationTrackers({ symbolIn: symbols }) ?? [];
    const mirrorSymbols = new Set(existingTrackers.map(t => String(t.symbol).toUpperCase()));
    const missingSymbols = symbols.filter(s => !mirrorSymbols.has(s.toUpperCase()));
    if (missingSymbols.length > 0) {
      // FAULT-TOLERANT BY DESIGN (spec 21 / degraded mode). This is the ONLY
      // Prisma read left on the run path, and it is reached whenever the mirror
      // lacks a symbol — which is the NORMAL case on a cold instance or a
      // restored snapshot. Unguarded it threw out of the whole run, so during a
      // plan-limit hold the daily recommendations job failed on exactly the
      // instances that needed it most. The backfill is only a mirror warm-up:
      // symbols it fails to backfill simply get fresh trackers built below, and
      // the 6h push reconciles them once the hold lifts.
      try {
        const prismaTrackers = await db8.orm.public.RecommendationTracker
          .where((r) => r.symbol.in(missingSymbols))
          .all();
        for (const t of prismaTrackers) {
          sqlite?.upsertRecommendationTracker({ ...t });
          existingTrackers.push(t as unknown as Record<string, unknown>);
        }
      } catch (err) {
        logger.warn({
          msg: "Recommendation tracker backfill unavailable — proceeding with mirror-only trackers",
          missing: missingSymbols.length,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const trackerMap = new Map(
      existingTrackers.map(t => [String(t.symbol).toUpperCase(), t]),
    );

    // Batch create NEW trackers — client-side ids + full rows into the mirror
    // (no Prisma createMany, no re-fetch: trackerMap already holds them).
    const newTrackerData = rankedResults
      .filter(r => !trackerMap.has(r.symbol.toUpperCase()))
      .map(r => ({
        id: randomUUID(),
        symbol: r.symbol,
        entryPrice: r.price,
        currentPrice: r.price,
        status: "active",
        timeHorizon: "medium" as const,
        screenerAttribution: r.screenerNames,
        targetPrice: r.price * 1.2, // Default 20% target
        stopLoss: r.price * 0.95, // Default 5% stop loss
        confidence: 0,
        aiRecommendation: "HOLD" as const,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

    for (const t of newTrackerData) {
      sqlite?.upsertRecommendationTracker(t);
      trackerMap.set(t.symbol.toUpperCase(), t);
    }

    // Update existing trackers — mirror write-through (full-row upsert, no
    // Prisma updateMany, no runInChunks). Runs over ALL ranked results; new
    // drafts (above) are already in trackerMap, so this is idempotent.
    let updatedTrackers = 0;
    for (const r of rankedResults) {
      const trackerRow = trackerMap.get(r.symbol.toUpperCase());
      if (!trackerRow) continue;
      sqlite?.upsertRecommendationTracker({
        ...trackerRow,
        currentPrice: r.price,
        screenerAttribution: r.screenerNames,
        lastCheckedAt: new Date(),
      });
      updatedTrackers++;
    }

    // Spec 53: promote prior picks. Today's symbols are persisted by now, so
    // close prior active Daily trackers whose symbol is absent from today's
    // set. Idempotent (closed rows no longer match "active"), bounded (5000),
    // swing trackers excluded (owned by the swing promotion), and skipped on an
    // empty run so a failed run never retires still-valid positions.
    if (sqlite && rankedResults.length > 0) {
      const priorActive = sqlite
        .getRecommendationTrackers({ status: ["active"], limit: 5000 })
        .filter((t) => String(t.timeHorizon ?? "") !== "swing");
      const { toClose } = splitTrackersForPromotion(
        priorActive.map((t) => ({ id: String(t.id), symbol: String(t.symbol) })),
        rankedResults.map((r) => r.symbol),
      );
      if (toClose.length > 0) {
        const closeSet = new Set(toClose);
        const closedAt = new Date();
        for (const row of priorActive) {
          if (!closeSet.has(String(row.id))) continue;
          sqlite.upsertRecommendationTracker({
            ...row,
            status: "closed",
            lastCheckedAt: closedAt,
            updatedAt: closedAt,
          });
        }
        logger.info({ msg: "Promoted prior recommendation trackers", closed: toClose.length, runId: run.id });
      }
    }

    // Create stock entries — client-side ids + full rows into the mirror.
    // volume is BigInt in Prisma; the mirror stores it as a number.
    const stockCreateData = rankedResults.map(r => {
      const tracker = trackerMap.get(r.symbol.toUpperCase());
      if (!tracker) return null;
      return {
        id: randomUUID(),
        runId: run.id,
        trackerId: tracker.id as string,
        symbol: r.symbol,
        price: r.price,
        change: r.change,
        changePercent: r.changePercent,
        volume: Number(Math.round(r.volume)),
        screenerAttribution: r.screenerNames,
        screenerCount: r.screenerCount,
        createdAt: new Date(),
      };
    }).filter((d): d is NonNullable<typeof d> => d !== null);

    for (const d of stockCreateData) {
      sqlite?.upsertDailyRecommendationStock(d);
    }

    // Build stockEntries for AI analysis
    for (const result of rankedResults) {
      stockEntries.push({
        symbol: result.symbol,
        price: result.price,
        change: result.change,
        changePercent: result.changePercent,
        volume: result.volume,
        screenerNames: result.screenerNames,
      });
    }

    // Update run with screener stats (mirror write-through)
    Object.assign(runRow, {
      totalScreeners: TOTAL_SCREENER_COUNT,
      successfulScreeners: successfulScreenerNames.size,
      totalStocks: totalRawHits,
      uniqueStocks: rankedResults.length,
    });
    sqlite?.upsertDailyRecommendationRun(runRow);

    // v3.12.0 stage log — persistence block completed (trackers + stocks + run).
    logger.info({
      msg: "Screener results persisted",
      runId: run.id,
      newTrackers: newTrackerData.length,
      updatedTrackers,
      stockEntries: stockCreateData.length,
    });

    // 7. AI Analysis with circuit breaker protection
    // Cap at MAX_AI_STOCKS to avoid overwhelming the AI provider
    const aiInput = stockEntries.slice(0, MAX_AI_STOCKS);
    const cappedCount = stockEntries.length - aiInput.length;
    if (cappedCount > 0) {
      logger.info({
        msg: "Capped stocks for AI analysis",
        total: stockEntries.length,
        processing: aiInput.length,
        skipped: cappedCount,
      });
    }

    // Enrich each stock's AI input with fundamental context (corp actions,
    // announcements, quarterly results) — batched once per run, best-effort:
    // a context failure drops the context, never the pipeline.
    const stockContextMap = await getRecommendationContext(
      aiInput.map((s) => s.symbol),
    );
    for (const entry of aiInput) {
      const ctx = stockContextMap[entry.symbol];
      if (ctx) entry.context = ctx;
    }
    const enrichedCount = Object.keys(stockContextMap).length;
    if (enrichedCount > 0) {
      logger.info({
        msg: "AI context enriched",
        enriched: enrichedCount,
        total: aiInput.length,
      });
    }

    // Audit: AI agent trigger
    await createAuditLog({
      action: "AI_AGENT_TRIGGER",
      resource: "recommendation_agent",
      resourceId: run.id,
      metadata: {
        runId: run.id,
        stocksToAnalyze: aiInput.length,
        totalStocks: stockEntries.length,
        triggerSource: "daily_recommendation_pipeline",
      },
    });

    const circuitBreaker = getAICircuitBreaker();
    let aiResults: StockAnalysisResult[] = [];

    // Resolve the effective AI config (DB `ai_config` Secret > env) so the admin's
    // saved model selection actually reaches the recommendation pipeline. Without
    // this, the pipeline fell back to the env-only default model and every run
    // defaulted to HOLD when that model 404'd on OpenRouter.
    const aiConfig = await loadConfig();

    // ── AI pre-flight gate (v3.8.0) ───────────────────────────────────────
    // Probe the configured model BEFORE spending 5 min × N batches on a
    // dead/saturated model. runAiConnectionTest already audits + notifies
    // admins on total failure; here we turn that into fast action:
    //   ok       → run normally with the configured model
    //   fallback → run THIS run on the recommended fallback model
    //   failed   → skip AI entirely (fail fast — never spend the 14-minute
    //              background cap timing out batch after batch). The zero-
    //              verdict sentinel below marks the run failed WITHOUT picks
    //              (v3.11.1) so Today's Picks keeps the last good run.
    const preflightTimeoutMs = 120_000; // nvidia free tier can take 90s+ to start
    let effectiveModel = aiConfig.model;
    let skipAi = false;
    if (aiInput.length > 0 && hasValidConfig(aiConfig)) {
      logger.info({
        msg: "AI pre-flight starting",
        configuredModel: aiConfig.model,
        stocks: aiInput.length,
      });
      const preflight = await runAiConnectionTest(preflightTimeoutMs);
      if (preflight.status === "ok") {
        logger.info({ msg: "AI pre-flight passed", model: effectiveModel });
      } else if (preflight.status === "fallback" && preflight.recommendedModel) {
        effectiveModel = preflight.recommendedModel;
        logger.warn({
          msg: "AI pre-flight: configured model failed — using fallback for this run",
          configuredModel: aiConfig.model,
          model: effectiveModel,
        });
      } else {
        skipAi = true;
        logger.error({
          msg: "AI pre-flight FAILED on all models — skipping AI (fail fast)",
          configuredModel: aiConfig.model,
        });
      }
    }

    // Prediction fallback for pre-flight skip / circuit-open / total AI failure.
    // Spec 43: fallback/prediction must remain actionable (directional BUY/SELL,
    // never HOLD on weak signals) with persisted targets and analysisMode.
    const predictionFallback = (_reason: string, errorMsg: string): StockAnalysisResult[] =>
      aiInput.map((s) => ({
        ...s,
        aiRecommendation: calculateFallbackRecommendation(s),
        tokensUsed: 0,
        executionMs: 0,
        success: true,
        analysisMode: ANALYSIS_MODE_PREDICTION,
        error: errorMsg,
      }));

    if (skipAi) {
      // Fail fast — zero AI calls. runAiConnectionTest already audited and
      // notified admins on the total failure.
      aiResults = predictionFallback(
        "AI pre-flight failed — prediction targets applied",
        "AI pre-flight failed — prediction targets applied",
      );
    } else {
      try {
        const aiStart = Date.now();
        const effectiveConfig =
          effectiveModel === aiConfig.model
            ? aiConfig
            : { ...aiConfig, model: effectiveModel };
        aiResults = await circuitBreaker.call(() =>
          analyzeStocks(aiInput, effectiveConfig),
        );
        const aiMs = Date.now() - aiStart;

        // Record AI performance metrics
        const metrics = getRecommendationMetrics();
        for (const result of aiResults) {
          metrics.record({
            success: result.success,
            responseTimeMs: result.executionMs,
            tokensUsed: result.tokensUsed,
          });
        }

        logger.info({
          msg: "AI analysis completed",
          total: aiResults.length,
          succeeded: aiResults.filter((r) => r.success).length,
          aiMs,
        });
      } catch (e) {
        const isCircuitOpen = e instanceof CircuitBreakerError;
        logger.warn({
          msg: isCircuitOpen
            ? "AI analysis blocked by circuit breaker"
            : "AI analysis failed, using defaults",
          error: e instanceof Error ? e.message : String(e),
        });

        // Record failure in performance monitor
        const metrics = getRecommendationMetrics();
        metrics.record({
          success: false,
          responseTimeMs: Date.now() - startTime,
          tokensUsed: 0,
        });

        aiResults = predictionFallback(
          isCircuitOpen
            ? "AI circuit breaker open — prediction targets applied"
            : "AI analysis failed — prediction targets applied",
          isCircuitOpen
            ? "Circuit breaker open"
            : e instanceof Error
              ? e.message
              : String(e),
        );
      }
    }

    // 8 & 9 & 10. Batch update stock entries, trackers, and record predictions
    //
    // Spec 43: persist usable picks with targets and analysisMode. Prediction
    // fallbacks are actionable (directional BUY/SELL) and are treated as
    // successful persisted results (not discarded). Only if there are truly no
    // results to persist do we fail without picks.
    const successfulResults = aiResults.filter((r) => r.success);
    // v3.52.0: `analyzeStocks()` already ranks the COMBINED batch results, but
    // re-assert it here so ANY caller/path (circuit-breaker fallback, cached
    // results) yields the same order: score (screener agreement) + confidence.
    // This order drives the DB row order, Today's Picks, and the Telegram body.
    successfulResults.sort((a, b) => {
      if (b.aiRecommendation.confidence !== a.aiRecommendation.confidence) {
        return b.aiRecommendation.confidence - a.aiRecommendation.confidence;
      }
      const scoreA = a.screenerNames?.length ?? 0;
      const scoreB = b.screenerNames?.length ?? 0;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return (b.marketCap ?? 0) - (a.marketCap ?? 0);
    });
    const aiFailed = aiResults.filter((r) => !r.success).length;

    if (successfulResults.length === 0 && aiResults.length > 0) {
      // No real AI verdicts means there are intentionally no daily-rec rows
      // to publish. Make the reason explicit in operational logs rather than
      // leaving the sheet's empty state ambiguous.
      logger.warn({
        msg: "Google Sheets daily-recs publish skipped: no successful AI verdicts",
        runId: run.id,
        attempted: aiResults.length,
        aiFailed: aiResults.length,
      });
      // Total AI failure — discard this run's picks entirely. The previous
      // good run remains the latest shown; no broadcast (nothing to say).
      const executionTimeMs = Date.now() - startTime;
      const aiError =
        aiResults[0]?.error ??
        "AI analysis failed on all stocks — run kept without picks";

      // Discard this run's mirror rows (client-created above) — the previous
      // good run stays the latest shown (mirror writes only).
      sqlite?.deleteRecommendationStocksByRun(run.id);
      Object.assign(runRow, {
        status: "failed",
        errorMessage: aiError,
        aiProcessed: 0,
        aiFailed: aiResults.length,
        uniqueStocks: 0,
        executionTimeMs,
        completedAt: new Date(),
        metadata: {
          screenerNames: Array.from(successfulScreenerNames),
          totalRawHits,
          aiUnavailable: true,
        },
      });
      sqlite?.upsertDailyRecommendationRun(runRow);

      await recordScreenerEvent(
        "run_failed",
        `Daily run failed — AI unavailable, no picks persisted: ${aiError}`,
        {
          runId: run.id,
          uniqueStocks: 0,
          aiProcessed: 0,
          aiFailed: aiResults.length,
          executionTimeMs,
        },
      );
      await createAuditLog({
        action: "SCREENER_RUN_FAILED",
        resource: "daily_recommendation",
        resourceId: run.id,
        errorMessage: aiError,
        metadata: {
          runId: run.id,
          uniqueStocks: 0,
          aiProcessed: 0,
          aiFailed: aiResults.length,
          executionTimeMs,
        },
      });

      invalidateRecommendationsCache();

      // v3.16.0: send a heartbeat so subscribers know the system is operating
      // normally even when AI failed on every stock (a silent failure makes the
      // bot look dead). v3.50.0: only the SCHEDULED/caller run notifies — the
      // Spec 30 catch-up retry passes notifyAiUnavailable:false so a day-long AI
      // outage produces ONE notice, not one per 5-min retry.
      if (notifyAiUnavailable) {
        try {
          const { broadcastToSubscribers } = await import("./telegramBotService");
          const { buildAiUnavailableNotice } = await import("./recommendationBroadcast");
          const tgMessage = buildAiUnavailableNotice();
          const sent = await broadcastToSubscribers("⚠️ AI Unavailable", tgMessage, {
            prependTitle: false,
            notificationType: "daily_recommendations_ai_unavailable",
            source: "daily_recommendation_service",
            triggeredBy: triggeredBy ?? "system",
            metadata: { runId: run?.id ?? runRow?.id ?? null, aiUnavailable: true },
          });
          logger.info({ msg: "Telegram broadcast for AI unavailability notice", sent });
        } catch (tgErr) {
          logger.warn({ msg: "Telegram AI-unavailable broadcast failed (non-critical)", error: tgErr });
        }
      } else {
        logger.info({ msg: "AI-unavailable notice suppressed (retry run — already notified today)" });
      }

      logger.warn({
        msg: "Daily run failed — AI unavailable on all stocks; last good run kept",
        runId: run.id,
        aiFailed: aiResults.length,
        executionTimeMs,
      });

      return {
        runId: run.id,
        totalScreeners: TOTAL_SCREENER_COUNT,
        successfulScreeners: successfulScreenerNames.size,
        totalStocks: totalRawHits,
        uniqueStocks: 0,
        aiProcessed: 0,
        aiFailed: aiResults.length,
        executionTimeMs,
        stocks: [],
      };
    }

    let aiProcessed = 0;

    // Pre-fetch all stock entries for this run from the mirror (written above)
    const allStockEntries = sqlite?.getRecommendationStocks(run.id) ?? [];
    const stockEntryMap = new Map(
      allStockEntries.map(e => [String(e.symbol).toUpperCase(), e]),
    );

    // Batch update stock entries and trackers via mirror write-through
    const predictionUpdates: Promise<unknown>[] = [];

    for (const aiResult of successfulResults) {
      const stockRow = stockEntryMap.get(aiResult.symbol.toUpperCase());
      if (!stockRow) {
        continue;
      }

      // 8. Update DailyRecommendationStock with AI results (mirror write-through)
      sqlite?.upsertDailyRecommendationStock({
        ...stockRow,
        aiRecommendation: aiResult.aiRecommendation.recommendation,
        confidence: aiResult.aiRecommendation.confidence,
        targetPrice: aiResult.aiRecommendation.targetPrice,
        stopLoss: aiResult.aiRecommendation.stopLoss,
        timeHorizon: aiResult.aiRecommendation.timeHorizon,
        analysisMode: aiResult.analysisMode ?? (aiResult.error ? ANALYSIS_MODE_PREDICTION : ANALYSIS_MODE_AI),
        reasoning: aiResult.aiRecommendation.reasoning,
        riskFactors: aiResult.aiRecommendation.riskFactors,
        aiTokensUsed: aiResult.tokensUsed,
        aiExecutionMs: aiResult.executionMs,
        aiSuccess: aiResult.success,
        aiError: aiResult.error ?? null,
      });

      // 9. Update RecommendationTracker with latest AI analysis (mirror write-through)
      const trackerRow = trackerMap.get(aiResult.symbol.toUpperCase());
      if (trackerRow) {
        sqlite?.upsertRecommendationTracker({
          ...trackerRow,
          aiRecommendation: aiResult.aiRecommendation.recommendation,
          confidence: aiResult.aiRecommendation.confidence,
          targetPrice: aiResult.aiRecommendation.targetPrice,
          stopLoss: aiResult.aiRecommendation.stopLoss,
          timeHorizon: aiResult.aiRecommendation.timeHorizon,
          analysisMode: aiResult.analysisMode ?? (aiResult.error ? ANALYSIS_MODE_PREDICTION : ANALYSIS_MODE_AI),
          reasoning: aiResult.aiRecommendation.reasoning,
          riskFactors: aiResult.aiRecommendation.riskFactors,
          currentPrice: aiResult.price,
        });
      }

      // 10. Record prediction for outcome tracking
      predictionUpdates.push(
        recordPrediction({
          agentType: "recommendation",
          symbol: aiResult.symbol,
          prediction: aiResult.aiRecommendation.recommendation,
          confidence: aiResult.aiRecommendation.confidence,
          entryPrice: aiResult.price,
          targetPrice: aiResult.aiRecommendation.targetPrice,
          stopLoss: aiResult.aiRecommendation.stopLoss,
          runId: run.id,
        }).catch((e) => {
          // Non-critical — prediction tracking must never break the run
          logger.warn({
            msg: "Prediction tracking failed",
            symbol: aiResult.symbol,
            error: e instanceof Error ? e.message : String(e),
          });
        }),
      );

      aiProcessed++;
    }

    // Execute prediction writes concurrently (chunked to bound concurrency)
    await runInChunks(predictionUpdates, 10, (chunk) => Promise.all(chunk));

    // Remove entries that never received a real AI verdict (failed-analyzed
    // + capped beyond MAX_AI_STOCKS) so Today's Picks shows ONLY analyzed
    // stocks — no synthetic HOLD rows (v3.11.1).
    if (successfulResults.length < stockEntries.length) {
      sqlite?.deleteRecommendationStocksByRun(
        run.id,
        successfulResults.map((r) => r.symbol),
      );
    }

    // 11. Complete run
    const executionTimeMs = Date.now() - startTime;

    Object.assign(runRow, {
      status: "completed",
      aiProcessed,
      aiFailed,
      uniqueStocks: successfulResults.length,
      executionTimeMs,
      completedAt: new Date(),
      metadata: {
        screenerNames: Array.from(successfulScreenerNames),
        totalRawHits,
      },
    });
    sqlite?.upsertDailyRecommendationRun(runRow);

    // Record completion event
    await recordScreenerEvent(
      "run_complete",
      `Daily run completed: ${aiProcessed}/${stockEntries.length} stocks analyzed in ${executionTimeMs}ms`,
      {
        runId: run.id,
        uniqueStocks: successfulResults.length,
        aiProcessed,
        aiFailed,
        executionTimeMs,
      },
    );

    // Audit: run completed
    await createAuditLog({
      action: "SCREENER_RUN_COMPLETE",
      resource: "daily_recommendation",
      resourceId: run.id,
      metadata: {
        runId: run.id,
        uniqueStocks: successfulResults.length,
        aiProcessed,
        aiFailed,
        executionTimeMs,
      },
    });

    // Append the picks to the Tracker `daily-rec` tab. Only stocks with a REAL
    // AI verdict are exported — synthetic fallback HOLDs are deliberately not
    // persisted (v3.11.1) and must not pollute the sheet either. Fire-and-forget.
    // Await the best-effort publish before the worker task completes. In
    // serverless/short-lived worker contexts, fire-and-forget can be cut off
    // after the recommendation run reports success, leaving the sheet empty.
    // ExportResult is non-throwing; publish failure never fails the run.
    const sheetExport = await exportDailyRecs(
      { runId: run.id, runDate: new Date(startTime).toISOString() },
      successfulResults
    );
    logger.info({
      msg: "Google Sheets daily-recs publish finished",
      runId: run.id,
      rows: successfulResults.length,
      outcome: sheetExport,
    });

    // Record health metrics
    await recordMetric({
      metricType: "screener_duration",
      metricName: "daily_recommendation_run",
      value: executionTimeMs,
      unit: "ms",
      source: "recommendation_service",
      metadata: {
        runId: run.id,
        uniqueStocks: successfulResults.length,
        aiProcessed,
        aiFailed,
      },
    });

    // Invalidate cache so next API request gets fresh data
    invalidateRecommendationsCache();

    // Broadcast to Telegram subscribers.
    // Suggestions = actionable picks only (BUY/SELL). HOLDs are never listed
    // as suggestions — an all-HOLD day sends a short notice instead (see
    // buildRecommendationBroadcast in recommendationBroadcast.ts).
    // v3.53 / Spec 36: per-UTC-day dedup so a single logical daily run (or a
    // missed-tick recovery + catch-up double-fire) can never send two daily
    // recommendations notices for the same day.
    try {
      const { broadcastToSubscribers } = await import("./telegramBotService");
      const { buildRecommendationBroadcast } = await import("./recommendationBroadcast");

      const noticeDay = new Date().toISOString().slice(0, 10);
      const alreadyNotifiedToday = lastDailyRecNoticeDay === noticeDay;
      if (!alreadyNotifiedToday) {
        lastDailyRecNoticeDay = noticeDay;
      }

      if (!alreadyNotifiedToday) {
        const tgMessage = buildRecommendationBroadcast(successfulResults, undefined, {
          aiDown: skipAi === true,
        });

        const sent = await broadcastToSubscribers("📈 Daily Recommendations", tgMessage, {
          prependTitle: false,
          notificationType: "daily_recommendations",
          source: "daily_recommendation_service",
          triggeredBy: triggeredBy ?? "system",
          metadata: {
            runId: run?.id ?? runRow?.id ?? null,
            uniqueStocks: successfulResults.length,
            aiDown: skipAi === true,
          },
        });
        logger.info({ msg: "Telegram broadcast for recommendations", sent });
      } else {
        logger.info({ msg: "Daily recommendations Telegram broadcast suppressed (already sent today)" });
      }
    } catch (tgErr) {
      // Non-critical: log but don't fail the run
      logger.warn({ msg: "Telegram broadcast failed (non-critical)", error: tgErr });
    }

    logger.info({
      msg: "Daily recommendation run finished",
      runId: run.id,
      uniqueStocks: successfulResults.length,
      aiProcessed,
      aiFailed,
      executionTimeMs,
    });

    return {
      runId: run.id,
      totalScreeners: TOTAL_SCREENER_COUNT,
      successfulScreeners: successfulScreenerNames.size,
      totalStocks: totalRawHits,
      uniqueStocks: successfulResults.length,
      aiProcessed,
      aiFailed,
      executionTimeMs,
      stocks: successfulResults.map((r) => ({
        symbol: r.symbol,
        aiRecommendation: r.aiRecommendation.recommendation,
        confidence: r.aiRecommendation.confidence,
      })),
    };
  } catch (error) {
    // Mark run as failed
    const executionTimeMs = Date.now() - startTime;
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    Object.assign(runRow, {
      status: "failed",
      errorMessage,
      executionTimeMs,
      completedAt: new Date(),
    });
    sqlite?.upsertDailyRecommendationRun(runRow);

    await recordScreenerEvent(
      "run_failed",
      `Daily run failed after ${executionTimeMs}ms: ${errorMessage}`,
      { runId: run.id, error: errorMessage },
    );

    // Audit: run failed
    await createAuditLog({
      action: "SCREENER_RUN_FAILED",
      resource: "daily_recommendation",
      resourceId: run.id,
      errorMessage,
      metadata: { runId: run.id, executionTimeMs, error: errorMessage },
    });

    await recordMetric({
      metricType: "screener_duration",
      metricName: "daily_recommendation_run",
      value: executionTimeMs,
      unit: "ms",
      source: "recommendation_service",
      metadata: { runId: run.id, error: errorMessage },
    });

    logger.error({
      msg: "Daily recommendation run failed",
      runId: run.id,
      executionTimeMs,
      error: errorMessage,
    });

    throw error;
  }
}

// ─── Checkpoint phases (Spec 42 — serverless bounded execution) ──────────

/**
 * Coordinator phase: create a DailyRecommendationRun, run screeners, persist
 * a stable symbol snapshot. Idempotent by runId.
 *
 * Returns { runId, totalScreeners, successfulScreeners, totalStocks,
 *           uniqueStocks, stockSymbols }.
 */
async function runCoordinatorPhase(
  options: {
    triggeredBy?: string;
    runId?: string;
  },
): Promise<DailyRunResult> {
  const startTime = Date.now();
  const triggeredBy = options.triggeredBy ?? "system";
  const runId = options.runId ?? randomUUID();

  logger.info({ msg: "Daily recommendation coordinator phase starting", runId, triggeredBy });

  // Idempotency: if a completed run with this runId already exists, skip.
  const existingRun = await db8.orm.public.DailyRecommendationRun
    .select("id", "status", "uniqueStocks", "completedAt")
    .first({ id: runId });
  if (existingRun && existingRun.status === "completed") {
    logger.info({
      msg: "Coordinator phase skipped — run already completed",
      runId,
      status: existingRun.status,
    });
    return {
      runId,
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: 0,
      uniqueStocks: Number(existingRun.uniqueStocks),
      aiProcessed: 0,
      aiFailed: 0,
      executionTimeMs: 0,
      stocks: [],
    };
  }

  // Create (or reuse) the run record — SQLite mirror write-through.
  const sqlite = getSqliteFallback();
  if (!sqlite) {
    logger.warn({
      msg: "SQLite mirror unavailable — coordinator phase will not persist rows",
      runId,
      triggeredBy,
    });
  }
  const runRow: Record<string, unknown> = {
    id: runId,
    status: "running",
    runDate: new Date(),
    triggeredBy,
    createdAt: new Date(),
  };
  sqlite?.upsertDailyRecommendationRun(runRow);

  // Record start event
  await recordScreenerEvent(
    "run_start",
    `Daily recommendation run started [${runId}]`,
    { runId, triggeredBy },
  ).catch((e) => logger.warn({ msg: "Start event failed", runId, error: e }));

  // Audit: screener run started
  await createAuditLog({
    action: "SCREENER_RUN_START",
    resource: "daily_recommendation",
    resourceId: runId,
    metadata: { runId, triggerSource: triggeredBy },
  }).catch((e) => logger.warn({ msg: "Start audit failed", runId, error: e }));

  // Run all screeners (Chartink 117 registry primary → TradingView fallback).
  const screenerResults = await runChartinkUnifiedScreeners({
    forceRefresh: true,
    excludeCategoryIds: ["swing"],
  }).catch((e) => {
    logger.error({ msg: "Screener run failed", runId, error: e instanceof Error ? e.message : String(e) });
    return [];
  });

  const successfulScreenerNames = new Set(
    screenerResults.flatMap((s) => s.screenerNames),
  );
  const totalRawHits = screenerResults.reduce(
    (sum, s) => sum + (s.screenerCount || 0),
    0,
  );

  // Select top stocks by market cap for AI analysis
  const rankedResults = selectTopByMarketCap(screenerResults, MAX_AI_STOCKS);
  const stockSymbols = rankedResults.map((r) => r.symbol);

  logger.info({
    msg: "Persisting screener results",
    uniqueStocks: rankedResults.length,
    runId,
  });

  // Pre-fetch existing trackers — mirror-first full rows.
  const symbols = stockSymbols;
  let existingTrackers: Array<Record<string, unknown>> =
    sqlite?.getRecommendationTrackers({ symbolIn: symbols }) ?? [];
  const mirrorSymbols = new Set(existingTrackers.map((t) => String(t.symbol).toUpperCase()));
  const missingSymbols = symbols.filter((s) => !mirrorSymbols.has(s.toUpperCase()));
  if (missingSymbols.length > 0) {
    try {
      const prismaTrackers = await db8.orm.public.RecommendationTracker
        .where((r) => r.symbol.in(missingSymbols))
        .all();
      for (const t of prismaTrackers) {
        sqlite?.upsertRecommendationTracker({ ...t });
        existingTrackers.push(t as unknown as Record<string, unknown>);
      }
    } catch (err) {
      logger.warn({
        msg: "Recommendation tracker backfill unavailable — proceeding with mirror-only trackers",
        missing: missingSymbols.length,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const trackerMap = new Map(
    existingTrackers.map((t) => [String(t.symbol).toUpperCase(), t]),
  );

  // Batch create NEW trackers into the mirror.
  const newTrackerData = rankedResults
    .filter((r) => !trackerMap.has(r.symbol.toUpperCase()))
    .map((r) => ({
      id: randomUUID(),
      symbol: r.symbol,
      entryPrice: r.price,
      currentPrice: r.price,
      status: "active",
      timeHorizon: "medium" as const,
      screenerAttribution: r.screenerNames,
      targetPrice: r.price * 1.2,
      stopLoss: r.price * 0.95,
      confidence: 0,
      aiRecommendation: "HOLD" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

  for (const t of newTrackerData) {
    sqlite?.upsertRecommendationTracker(t);
    trackerMap.set(t.symbol.toUpperCase(), t);
  }

  // Update existing trackers — mirror write-through.
  let updatedTrackers = 0;
  for (const r of rankedResults) {
    const trackerRow = trackerMap.get(r.symbol.toUpperCase());
    if (!trackerRow) continue;
    sqlite?.upsertRecommendationTracker({
      ...trackerRow,
      currentPrice: r.price,
      screenerAttribution: r.screenerNames,
      lastCheckedAt: new Date(),
    });
    updatedTrackers++;
  }

  // Create stock entries into the mirror.
  const stockCreateData = rankedResults.map((r) => {
    const tracker = trackerMap.get(r.symbol.toUpperCase());
    if (!tracker) return null;
    return {
      id: randomUUID(),
      runId,
      trackerId: tracker.id as string,
      symbol: r.symbol,
      price: r.price,
      change: r.change,
      changePercent: r.changePercent,
      volume: Number(Math.round(r.volume)),
      screenerAttribution: r.screenerNames,
      screenerCount: r.screenerCount,
      createdAt: new Date(),
    };
  }).filter((d): d is NonNullable<typeof d> => d !== null);

  for (const d of stockCreateData) {
    sqlite?.upsertDailyRecommendationStock(d);
  }

  // Update run with screener stats (mirror write-through).
  Object.assign(runRow, {
    totalScreeners: TOTAL_SCREENER_COUNT,
    successfulScreeners: successfulScreenerNames.size,
    totalStocks: totalRawHits,
    uniqueStocks: rankedResults.length,
  });
  sqlite?.upsertDailyRecommendationRun(runRow);

  // ─── Spawn checkpoint tasks (Spec 42 §5.5) ─────────────────────────────
  // Split ranked symbols into bounded batches and spawn one WorkerTask per
  // batch, plus a finalizer task. All tasks use taskType "recommendations"
  // with triggeredBy "batch"/"finalizer" and carry the runId + phase in the
  // payload. The runner claims each task independently across invocations.
  const BATCH_SIZE = 10; // stocks per AI batch — bounded for serverless budget
  const batches: string[][] = [];
  for (let i = 0; i < stockSymbols.length; i += BATCH_SIZE) {
    batches.push(stockSymbols.slice(i, i + BATCH_SIZE));
  }

  const { spawnRegularTask } = await import("@/lib/services/worker/task-orchestrator");

  // Spawn batch tasks — one per slice.
  for (let bi = 0; bi < batches.length; bi += 1) {
    await spawnRegularTask({
      name: `Daily Rec Batch ${bi + 1}/${batches.length}`,
      taskType: "recommendations",
      triggeredBy: "batch",
      priority: 6,
      maxRetries: 3,
      payload: {
        phase: "batch",
        runId,
        batchIndex: bi,
        stockSlice: batches[bi],
      },
    });
  }

  // Spawn the finalizer task — runs after all batches complete.
  await spawnRegularTask({
    name: `Daily Rec Finalizer`,
    taskType: "recommendations",
    triggeredBy: "finalizer",
    priority: 5,
    maxRetries: 10, // allow retries while batches complete
    payload: {
      phase: "finalizer",
      runId,
    },
  });

  logger.info({
    msg: "Coordinator phase complete — batch + finalizer tasks spawned",
    runId,
    batchCount: batches.length,
    stockCount: stockSymbols.length,
  });

  return {
    runId,
    totalScreeners: TOTAL_SCREENER_COUNT,
    successfulScreeners: successfulScreenerNames.size,
    totalStocks: totalRawHits,
    uniqueStocks: rankedResults.length,
    aiProcessed: 0,
    aiFailed: 0,
    executionTimeMs: Date.now() - startTime,
    stocks: [],
  };
}

/**
 * Batch phase: AI analysis for one bounded batch of stocks.
 *
 * Payload expectations (from WorkerTask.payload):
 *   { runId, batchIndex, stockSlice: string[] }
 *
 * Idempotent by parentTaskId + batchIndex: if DailyRecommendationStock rows
 * for this runId already carry AI verdicts for these symbols, the AI call is
 * skipped and existing results are reused.
 *
 * Returns { runId, batchIndex, analyzed, aiProcessed, aiFailed }.
 */
async function runBatchPhase(
  options: {
    runId?: string;
    batchIndex?: number;
    stockSlice?: string[];
    parentTaskId?: string;
  },
): Promise<DailyRunResult> {
  const startTime = Date.now();
  const runId = options.runId;
  const batchIndex = options.batchIndex ?? 0;
  const stockSlice = options.stockSlice ?? [];

  if (!runId) {
    throw new Error("Batch phase requires runId");
  }

  logger.info({
    msg: "Daily recommendation batch phase starting",
    runId,
    batchIndex,
    stockCount: stockSlice.length,
  });

  // Build stock entries for AI analysis from the mirror's stock entries for this run.
  const sqlite = getSqliteFallback();
  const allStockEntries = sqlite?.getRecommendationStocks(runId) ?? [];
  const stockEntryMap = new Map(
    allStockEntries.map((e) => [String(e.symbol).toUpperCase(), e]),
  );

  // Filter to this batch's symbols that have stock entries.
  const batchSymbols = stockSlice.filter((s) => stockEntryMap.has(s.toUpperCase()));
  if (batchSymbols.length === 0) {
    logger.warn({
      msg: "Batch phase skipped — no stock entries for batch symbols",
      runId,
      batchIndex,
    });
    return {
      runId,
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: 0,
      uniqueStocks: 0,
      aiProcessed: 0,
      aiFailed: 0,
      executionTimeMs: Date.now() - startTime,
      stocks: [],
    };
  }

  // Idempotency: check if AI results already exist for these symbols in this run.
  const alreadyProcessed = batchSymbols.filter((sym) => {
    const entry = stockEntryMap.get(sym.toUpperCase());
    return Boolean(entry && entry.aiSuccess === true && entry.aiRecommendation);
  });
  if (alreadyProcessed.length === batchSymbols.length) {
    logger.info({
      msg: "Batch phase skipped — all symbols already analyzed",
      runId,
      batchIndex,
      count: batchSymbols.length,
    });
    return {
      runId,
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: 0,
      uniqueStocks: batchSymbols.length,
      aiProcessed: batchSymbols.length,
      aiFailed: 0,
      executionTimeMs: Date.now() - startTime,
      stocks: alreadyProcessed.map((sym) => {
        const entry = stockEntryMap.get(sym.toUpperCase());
        return {
          symbol: sym,
          aiRecommendation: String(entry?.aiRecommendation ?? "HOLD"),
          confidence: Number(entry?.confidence ?? 0),
        };
      }),
    };
  }

  // Build AI input for unprocessed symbols.
  const symbolsToAnalyze = batchSymbols.filter(
    (sym) => !alreadyProcessed.includes(sym),
  );
  const aiInput: StockAnalysisInput[] = symbolsToAnalyze.map((sym) => {
    const entry = stockEntryMap.get(sym.toUpperCase());
    return {
      symbol: String(entry?.symbol ?? sym),
      price: typeof entry?.price === "number" ? entry.price : 0,
      change: typeof entry?.change === "number" ? entry.change : 0,
      changePercent: typeof entry?.changePercent === "number" ? entry.changePercent : 0,
      volume: typeof entry?.volume === "number" ? entry.volume : 0,
      screenerNames: Array.isArray(entry?.screenerAttribution)
        ? (entry.screenerAttribution as string[])
        : [],
    };
  });

  // Enrich with fundamental context (best-effort).
  try {
    const stockContextMap = await getRecommendationContext(aiInput.map((s) => s.symbol));
    for (const entry of aiInput) {
      const ctx = stockContextMap[entry.symbol];
      if (ctx) {

        (entry as any).context = ctx;
      }
    }
  } catch (e) {
    // Context failure drops context, never the pipeline.
    logger.warn({ msg: "Batch context enrichment failed", runId, batchIndex, error: e });
  }

  // AI pre-flight gate.
  const circuitBreaker = getAICircuitBreaker();
  const aiConfig: AIConfig = await loadConfig().catch(() => getDefaultConfig());
  let skipAi = false;
  let effectiveModel = aiConfig.model;
  if (aiInput.length > 0 && hasValidConfig(aiConfig)) {
    const preflight = await runAiConnectionTest(120_000);
    if (preflight.status === "ok") {
      // proceed
    } else if (preflight.status === "fallback" && preflight.recommendedModel) {
      effectiveModel = preflight.recommendedModel;
    } else {
      skipAi = true;
    }
  }

  let aiResults: StockAnalysisResult[] = [];
  if (skipAi) {
    aiResults = aiInput.map((s) => ({
      ...s,
      aiRecommendation: calculateFallbackRecommendation(s),
      tokensUsed: 0,
      executionMs: 0,
      success: true,
      analysisMode: ANALYSIS_MODE_PREDICTION,
      error: "AI pre-flight failed — prediction targets applied",
    } as StockAnalysisResult));
  } else {
    try {
      const effectiveConfig: AIConfig =
        effectiveModel === aiConfig.model
          ? aiConfig
          : { ...aiConfig, model: effectiveModel };
      aiResults = await circuitBreaker.call(() =>
        analyzeStocks(aiInput, effectiveConfig),
      );
    } catch (e) {
      logger.warn({
        msg: "Batch AI analysis failed — using fallback",
        runId,
        batchIndex,
        error: e instanceof Error ? e.message : String(e),
      });
      aiResults = aiInput.map((s) => ({
        ...s,
        aiRecommendation: calculateFallbackRecommendation(s),
        tokensUsed: 0,
        executionMs: 0,
        success: true,
        analysisMode: ANALYSIS_MODE_PREDICTION,
        error: "AI analysis failed — prediction targets applied",
      } as StockAnalysisResult));
    }
  }

  const successfulResults = aiResults.filter((r) => r.success);
  const aiFailed = aiResults.length - successfulResults.length;

  // Update stock entries and trackers via mirror write-through.
  let aiProcessed = 0;
  const predictionUpdates: Promise<unknown>[] = [];

  for (const aiResult of successfulResults) {
    const stockRow = stockEntryMap.get(aiResult.symbol.toUpperCase());
    if (!stockRow) continue;

    sqlite?.upsertDailyRecommendationStock({
      ...stockRow,
      aiRecommendation: aiResult.aiRecommendation.recommendation,
      confidence: aiResult.aiRecommendation.confidence,
      targetPrice: aiResult.aiRecommendation.targetPrice,
      stopLoss: aiResult.aiRecommendation.stopLoss,
      timeHorizon: aiResult.aiRecommendation.timeHorizon,
      analysisMode: aiResult.analysisMode ?? (aiResult.error ? ANALYSIS_MODE_PREDICTION : ANALYSIS_MODE_AI),
      reasoning: aiResult.aiRecommendation.reasoning,
      riskFactors: aiResult.aiRecommendation.riskFactors,
      aiTokensUsed: aiResult.tokensUsed,
      aiExecutionMs: aiResult.executionMs,
      aiSuccess: aiResult.success,
      aiError: aiResult.error ?? null,
    });

    const trackerRow = trackerMapFromRun(runId, sqlite).get(aiResult.symbol.toUpperCase());
    if (trackerRow) {
      sqlite?.upsertRecommendationTracker({
        ...trackerRow,
        aiRecommendation: aiResult.aiRecommendation.recommendation,
        confidence: aiResult.aiRecommendation.confidence,
        targetPrice: aiResult.aiRecommendation.targetPrice,
        stopLoss: aiResult.aiRecommendation.stopLoss,
        timeHorizon: aiResult.aiRecommendation.timeHorizon,
        analysisMode: aiResult.analysisMode ?? (aiResult.error ? ANALYSIS_MODE_PREDICTION : ANALYSIS_MODE_AI),
        reasoning: aiResult.aiRecommendation.reasoning,
        riskFactors: aiResult.aiRecommendation.riskFactors,
        currentPrice: aiResult.price,
      });
    }

    predictionUpdates.push(
      recordPrediction({
        agentType: "recommendation",
        symbol: aiResult.symbol,
        prediction: aiResult.aiRecommendation.recommendation,
        confidence: aiResult.aiRecommendation.confidence,
        entryPrice: aiResult.price,
        targetPrice: aiResult.aiRecommendation.targetPrice,
        stopLoss: aiResult.aiRecommendation.stopLoss,
        runId,
      }).catch((e) => {
        logger.warn({ msg: "Prediction tracking failed", symbol: aiResult.symbol, error: e });
      }),
    );

    aiProcessed++;
  }

  await runInChunks(predictionUpdates, 10, (chunk) => Promise.all(chunk));

  logger.info({
    msg: "Batch phase complete",
    runId,
    batchIndex,
    analyzed: aiResults.length,
    aiProcessed,
    aiFailed,
  });

  return {
    runId,
    totalScreeners: 0,
    successfulScreeners: 0,
    totalStocks: 0,
    uniqueStocks: aiResults.length,
    aiProcessed,
    aiFailed,
    executionTimeMs: Date.now() - startTime,
    stocks: successfulResults.map((r) => ({
      symbol: r.symbol,
      aiRecommendation: r.aiRecommendation.recommendation,
      confidence: r.aiRecommendation.confidence,
    })),
  };
}

/**
 * Finalizer phase: wait for all batches to complete, rank results, publish
 * (Sheets/Telegram), invalidate cache, mark run completed.
 *
 * Idempotent: if the run is already completed, skip. If batches are not yet
 * all terminal, resets this task to "pending" so the runner re-claims it on
 * the next tick — no auto-retry mechanism is needed.
 *
 * @param options.taskId WorkerTask id (for resetting to pending when not ready).
 * @param options.runId Run id.
 *
 * Returns { runId, uniqueStocks, aiProcessed, aiFailed }.
 */
async function runFinalizerPhase(
  options: {
    taskId?: string;
    runId?: string;
  },
): Promise<DailyRunResult> {
  const startTime = Date.now();
  const taskId = options.taskId;
  const runId = options.runId;

  if (!runId) {
    throw new Error("Finalizer phase requires runId");
  }

  logger.info({ msg: "Daily recommendation finalizer phase starting", runId, taskId });

  // Idempotency: if run already completed, skip.
  const existingRun = await db8.orm.public.DailyRecommendationRun
    .select("id", "status", "uniqueStocks")
    .first({ id: runId });
  if (existingRun && existingRun.status === "completed") {
    logger.info({
      msg: "Finalizer phase skipped — run already completed",
      runId,
    });
    return {
      runId,
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: 0,
      uniqueStocks: Number(existingRun.uniqueStocks),
      aiProcessed: 0,
      aiFailed: 0,
      executionTimeMs: 0,
      stocks: [],
    };
  }

  // Gather all stock entries for this run from the mirror.
  const sqlite = getSqliteFallback();
  const allStockEntries = sqlite?.getRecommendationStocks(runId) ?? [];

  // Readiness check: every stock entry for this run must carry an AI verdict.
  const allHaveVerdict = allStockEntries.length > 0 &&
    allStockEntries.every((e) => e.aiSuccess === true && e.aiRecommendation);

  if (!allHaveVerdict) {
    // Batches not all done — reset this task to pending so the runner can
    // re-claim it on the next tick. Do NOT mark failed; batches are still
    // in flight and will complete independently.
    if (taskId) {
      try {
        await db8.orm.public.WorkerTask.where({ id: taskId }).update({
          status: "pending",
          startedAt: null,
          assignedTo: null,
        });
        logger.info({
          msg: "Finalizer phase — batches not ready, resetting task to pending",
          runId,
          taskId,
          stockCount: allStockEntries.length,
        });
      } catch (e) {
        logger.warn({
          msg: "Finalizer phase — failed to reset task to pending",
          runId,
          taskId,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return {
      runId,
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: 0,
      uniqueStocks: 0,
      aiProcessed: 0,
      aiFailed: 0,
      executionTimeMs: Date.now() - startTime,
      stocks: [],
    };
  }

  // Only stocks with real AI verdicts are "successful".
  const successfulResults = allStockEntries.filter(
    (e) => e.aiSuccess === true && e.aiRecommendation,
  ) as Array<Record<string, any>>;

  // v3.52.0 ranking: confidence desc → screener score → market cap → symbol.
  successfulResults.sort((a, b) => {
    if (Number(b.confidence) !== Number(a.confidence)) {
      return Number(b.confidence) - Number(a.confidence);
    }
    const scoreA = Array.isArray(a.screenerNames) ? a.screenerNames.length : 0;
    const scoreB = Array.isArray(b.screenerNames) ? b.screenerNames.length : 0;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return Number(b.marketCap ?? 0) - Number(a.marketCap ?? 0);
  });

  const aiProcessed = successfulResults.length;
  const aiFailed = allStockEntries.length - aiProcessed;

  // Handle the all-AI-failed case: mark run failed with no picks.
  if (aiProcessed === 0 && allStockEntries.length > 0) {
    const sqlite2 = getSqliteFallback();
    sqlite2?.deleteRecommendationStocksByRun(runId);
    Object.assign({}, {
      status: "failed",
      errorMessage: "AI analysis failed on all stocks — run kept without picks",
      aiProcessed: 0,
      aiFailed: allStockEntries.length,
      uniqueStocks: 0,
      executionTimeMs: Date.now() - startTime,
      completedAt: new Date(),
      metadata: { aiUnavailable: true },
    });
    sqlite2?.upsertDailyRecommendationRun({
      id: runId,
      status: "failed",
      errorMessage: "AI analysis failed on all stocks — run kept without picks",
      aiProcessed: 0,
      aiFailed: allStockEntries.length,
      uniqueStocks: 0,
      executionTimeMs: Date.now() - startTime,
      completedAt: new Date(),
      metadata: { aiUnavailable: true },
    });

    await recordScreenerEvent(
      "run_failed",
      `Daily run failed — AI unavailable, no picks persisted`,
      { runId, uniqueStocks: 0, aiProcessed: 0, aiFailed: allStockEntries.length },
    ).catch(() => {});

    invalidateRecommendationsCache();

    logger.warn({
      msg: "Finalizer phase — AI unavailable on all stocks",
      runId,
      aiFailed: allStockEntries.length,
    });

    return {
      runId,
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: 0,
      uniqueStocks: 0,
      aiProcessed: 0,
      aiFailed: allStockEntries.length,
      executionTimeMs: Date.now() - startTime,
      stocks: [],
    };
  }

  // Cap to MAX_RECOMMENDED_STOCKS for Today's Picks.
  const topPicks = successfulResults.slice(0, MAX_RECOMMENDED_STOCKS);

  // Complete the run.
  const executionTimeMs = Date.now() - startTime;
  const runRowUpdate: Record<string, unknown> = {
    status: "completed",
    aiProcessed,
    aiFailed,
    uniqueStocks: aiProcessed,
    executionTimeMs,
    completedAt: new Date(),
    metadata: {
      screenerNames: [],
      topPicksCount: topPicks.length,
    },
  };
  sqlite?.upsertDailyRecommendationRun({ id: runId, ...runRowUpdate });

  // Record completion event.
  await recordScreenerEvent(
    "run_complete",
    `Daily run completed: ${aiProcessed}/${allStockEntries.length} stocks analyzed in ${executionTimeMs}ms`,
    {
      runId,
      uniqueStocks: aiProcessed,
      aiProcessed,
      aiFailed,
      executionTimeMs,
    },
  ).catch(() => {});

  // Audit: run completed.
  await createAuditLog({
    action: "SCREENER_RUN_COMPLETE",
    resource: "daily_recommendation",
    resourceId: runId,
    metadata: {
      runId,
      uniqueStocks: aiProcessed,
      aiProcessed,
      aiFailed,
      executionTimeMs,
    },
  }).catch(() => {});

  // Publish to Google Sheets (fire-and-forget, non-throwing).
  try {
    const { exportDailyRecs } = await import("./googleSheets/exporter");
    const sheetStocks: DailyRecStockInput[] = topPicks.map((r: any) => ({
      symbol: String(r.symbol),
      price: Number(r.price ?? 0),
      change: Number(r.change ?? 0),
      changePercent: Number(r.changePercent ?? 0),
      volume: Number(r.volume ?? 0),
      screenerNames: Array.isArray(r.screenerAttribution) ? r.screenerAttribution : (Array.isArray(r.screenerNames) ? r.screenerNames : []),
      success: r.aiSuccess !== false,
      aiRecommendation: {
        recommendation: String(r.aiRecommendation ?? "HOLD") as "BUY" | "HOLD" | "SELL",
        confidence: Number(r.confidence ?? 0),
        targetPrice: r.targetPrice != null ? Number(r.targetPrice) : null,
        stopLoss: r.stopLoss != null ? Number(r.stopLoss) : null,
        timeHorizon: r.timeHorizon != null ? String(r.timeHorizon) : null,
        reasoning: r.reasoning != null ? String(r.reasoning) : null,
      } as import("./googleSheets/rows").DailyRecVerdict | null,
      analysisMode: (r.analysisMode as "AI Targets" | "Prediction Targets" | null | undefined)
        ?? (r.aiSuccess === false ? "Prediction Targets" : "AI Targets"),
    }));
    const sheetExport = await exportDailyRecs(
      { runId, runDate: new Date(startTime).toISOString() },
      sheetStocks,
    );
    logger.info({
      msg: "Google Sheets daily-recs publish finished",
      runId,
      rows: sheetStocks.length,
      outcome: sheetExport,
    });
  } catch (e) {
    logger.warn({ msg: "Sheets publish failed (non-critical)", runId, error: e });
  }

  // Record metrics.
  try {
    await recordMetric({
      metricType: "screener_duration",
      metricName: "daily_recommendation_run",
      value: executionTimeMs,
      unit: "ms",
      source: "recommendation_service",
      metadata: {
        runId,
        uniqueStocks: aiProcessed,
        aiProcessed,
        aiFailed,
      },
    });
  } catch (e) {
    logger.warn({ msg: "Metric record failed", runId, error: e });
  }

  // Invalidate cache so next API request gets fresh data.
  invalidateRecommendationsCache();

  // Broadcast to Telegram subscribers (Spec 36 per-day dedup via module-level flag).
  try {
    const { broadcastToSubscribers } = await import("./telegramBotService");
    const { buildRecommendationBroadcast } = await import("./recommendationBroadcast");

    const noticeDay = new Date().toISOString().slice(0, 10);
    if (lastDailyRecNoticeDay !== noticeDay) {
      lastDailyRecNoticeDay = noticeDay;

      const tgStocks: Array<{
        symbol: string;
        price: number;
        aiRecommendation: {
          recommendation: "BUY" | "HOLD" | "SELL";
          confidence: number;
          targetPrice: number;
          stopLoss: number;
        };
        screenerNames?: string[];
        analysisMode?: "AI Targets" | "Prediction Targets" | null;
      }> = topPicks.map((r: any) => ({
        symbol: String(r.symbol),
        price: Number(r.price ?? 0),
        aiRecommendation: {
          recommendation: String(r.aiRecommendation ?? "HOLD") as "BUY" | "HOLD" | "SELL",
          confidence: Number(r.confidence ?? 0),
          targetPrice: r.targetPrice != null ? Number(r.targetPrice) : 0,
          stopLoss: r.stopLoss != null ? Number(r.stopLoss) : 0,
        },
        screenerNames: Array.isArray(r.screenerAttribution) ? r.screenerAttribution : (Array.isArray(r.screenerNames) ? r.screenerNames : []),
        analysisMode: (r.analysisMode as "AI Targets" | "Prediction Targets" | null | undefined)
          ?? (r.aiSuccess === false ? "Prediction Targets" : "AI Targets"),
      }));
      const aiDown = tgStocks.length > 0 && tgStocks.every((s) => s.analysisMode === "Prediction Targets");
      const tgMessage = buildRecommendationBroadcast(tgStocks, undefined, {
        aiDown,
      });
      const sent = await broadcastToSubscribers("📈 Daily Recommendations", tgMessage, {
        prependTitle: false,
        notificationType: "daily_recommendations",
        source: "daily_recommendation_service",
        triggeredBy: "system",
        metadata: {
          runId,
          uniqueStocks: tgStocks.length,
          aiDown,
          phase: "finalizer",
        },
      });
      logger.info({ msg: "Telegram broadcast for recommendations", runId, sent });
    } else {
      logger.info({ msg: "Telegram broadcast suppressed (already sent today)", runId });
    }
  } catch (tgErr) {
    logger.warn({ msg: "Telegram broadcast failed (non-critical)", runId, error: tgErr });
  }

  logger.info({
    msg: "Finalizer phase complete",
    runId,
    uniqueStocks: aiProcessed,
    aiProcessed,
    aiFailed,
    executionTimeMs,
  });

  return {
    runId,
    totalScreeners: 0,
    successfulScreeners: 0,
    totalStocks: 0,
    uniqueStocks: aiProcessed,
    aiProcessed,
    aiFailed,
    executionTimeMs,
    stocks: topPicks.map((r) => ({
      symbol: r.symbol,
      aiRecommendation: r.aiRecommendation,
      confidence: r.confidence,
    })),
  };
}

/**
 * Build a tracker map for a run from the SQLite mirror. Returns an empty map
 * if the mirror is unavailable.
 */
function trackerMapFromRun(
  runId: string,
  sqlite: ReturnType<typeof getSqliteFallback> | undefined,
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  if (!sqlite) return map;
  try {
    // Get all trackers and index by symbol for lookup.
    const trackers = sqlite.getRecommendationTrackers?.() ?? [];
    for (const t of trackers) {
      map.set(String(t.symbol).toUpperCase(), t);
    }
  } catch {
    // Ignore — map stays empty.
  }
  return map;
}

// ─── Performance Tracking ────────────────────────────────────────────────

/**
 * Check all tracking recommendations against current market prices.
 *
 * Called by the SYSTEM cron job at 4:00 PM IST Mon–Fri (worker task with
 * `triggeredBy: "system"`).
 *
 * For each {@link RecommendationTracker} in `tracking`:
 * 1. Fetch current price from daily_prices (single batch query)
 * 2. Update currentPrice + lastCheckedAt for EVERY tracker (keeps the
 *    Performance tab's return % fresh even when status is unchanged)
 * 3. If targetPrice hit → `target_achieved`; if stopLoss hit → `stop_loss_hit`
 * 4. Status changes are recorded in RecommendationStatusHistory with
 *    `triggerSource: "system"`
 * 5. At the end, run the 360-day archival sweep and invalidate all caches
 *
 * v3.5.0: removed the 30-day expiry path (EXPIRY_DAYS). Trackers stay in
 * `tracking` indefinitely until they hit target/SL or age past 360 days.
 */
export async function checkRecommendationPerformance(): Promise<PerformanceCheckResult> {
  const startTime = Date.now();

  // SQLite mirror handle for write-through (Plan 09 Phase 6) — hoisted so the
  // per-tracker loop below never re-resolves it
  const sqlite = getSqliteFallback();

  logger.info({ msg: "Performance check starting" });

  // Spec 53: expire active Daily trackers older than 90 days before checking
  // performance. Non-fatal — a sweep failure must never abort the check.
  try {
    await expireStaleTrackers();
  } catch (expiryError) {
    logger.warn({
      msg: "Recommendation tracker expiry sweep failed",
      error: expiryError instanceof Error ? expiryError.message : String(expiryError),
    });
  }

  // Batch fetch all tracking trackers and their latest prices in one query each
  // Instead of N individual price queries, we do 1 query with DISTINCT ON
  const activeTrackers = await db8.orm.public.RecommendationTracker
    .where((r) => r.status.in(["tracking", "active"]))
    .all();

  if (activeTrackers.length === 0) {
    // Still run the archival sweep — aged trackers of ANY status need cleanup.
    const archive = await archiveRecommendations();
    // Run-level audit parity with the main path (design §3/§8)
    await Promise.allSettled([
      createAuditLog({
        action: "RECOMMENDATION_PERFORMANCE_CHECK",
        resource: "recommendation-tracker",
        method: "SYSTEM",
        path: "system:checkRecommendationPerformance",
        responseStatus: 200,
        responseTime: 0,
        metadata: { checked: 0, targetAchieved: 0, stopLossHit: 0, archived: archive.archived },
      }),
      recordSystemEvent("performance_check", `Performance check completed: 0 tracked, ${archive.archived} archived`, "info", {
        checked: 0,
        targetAchieved: 0,
        stopLossHit: 0,
        archived: archive.archived,
      }).catch((e) => {
        logger.warn({ msg: "Performance check system event failed", error: e instanceof Error ? String(e) : String(e) });
      }),
    ]);
    return {
      checked: 0,
      targetAchieved: 0,
      stopLossHit: 0,
      archived: archive.archived,
      executionTimeMs: 0,
      updated: 0,
      skippedNoPrice: 0,
    };
  }

  // Get all unique symbols
  const trackerSymbols = activeTrackers.map(t => t.symbol);

  // Batch fetch latest prices for ALL trackers in ONE query
  const latestPrices = await dynamicRawQuery<{ ticker: string; close: number | null }>(
    `SELECT DISTINCT ON (ticker) ticker, close
    FROM daily_prices
    WHERE ticker = ANY($1)
    ORDER BY ticker, "tradeDate" DESC`,
    [trackerSymbols],
  );

  // Build price lookup map
  const priceMap = new Map(latestPrices.filter(p => p.close !== null).map(p => [p.ticker, Number(p.close)]));

  // ── v3.12.0 live-price fallback ───────────────────────────────────────────
  // Trackers with NO `daily_prices` rows (fresh trackers, sync gaps) were
  // skipped with a warning every run — their currentPrice never updated, their
  // status could never flip, and the Performance tab showed "—" (prod
  // 2026-08-16: 130 tracking trackers, only 8 had price rows). Fall back to a
  // live quote via getStockQuote (market-cache 60s TTL; DB-first when the
  // market is closed). Capped + bounded concurrency + never throws.
  const MAX_LIVE_FALLBACK_SYMBOLS = 50;
  const missingSymbols = [
    ...new Set(trackerSymbols.filter((s) => !priceMap.has(s))),
  ].slice(0, MAX_LIVE_FALLBACK_SYMBOLS);
  if (missingSymbols.length > 0) {
    try {
      const { getStockQuote } = await import("@/lib/stock-service");
      const bridged: { symbol: string; price: number }[] = [];
      for (let i = 0; i < missingSymbols.length; i += 10) {
        const chunk = missingSymbols.slice(i, i + 10);
        const settled = await Promise.allSettled(
          chunk.map(async (symbol) => {
            const quote = await getStockQuote(symbol, false);
            const price = quote?.lastPrice ?? quote?.closePrice;
            return { symbol, price: typeof price === "number" && price > 0 ? price : null };
          }),
        );
        for (const r of settled) {
          if (r.status === "fulfilled" && r.value.price != null) {
            bridged.push({ symbol: r.value.symbol, price: r.value.price });
          }
        }
      }
      let added = 0;
      for (const row of bridged) {
        if (!priceMap.has(row.symbol)) {
          priceMap.set(row.symbol, row.price);
          added++;
        }
      }
      logger.info({
        msg: "Perf check: live-price fallback",
        missing: missingSymbols.length,
        bridged: added,
      });
    } catch (error) {
      logger.warn({
        msg: "Perf check: live-price fallback failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let checked = 0;
  let updated = 0;
  let skippedNoPrice = 0;
  let targetAchieved = 0;
  let stopLossHit = 0;

  // Mirror write-through (Plan 09 Phase 6) — tracker/status-history rows go to
  // the SQLite mirror; only AI event logs are still batched below
  const eventLogs: Promise<unknown>[] = [];

  // Spec 43: bounded/idempotent prediction+mode backfill for eligible rows.
  const PERF_BACKFILL_LIMIT = 200;
  let backfilled = 0;

  for (const tracker of activeTrackers) {
    checked++;

    // Backfill mode/targets when missing or when legacy targeted rows lack mode.
    let trackerForEval: any = tracker;
    const hasTargets = Number(tracker.targetPrice) > 0 && Number(tracker.stopLoss) > 0;
    const hasMode = typeof (tracker as any).analysisMode === "string" && (tracker as any).analysisMode;
    if (backfilled < PERF_BACKFILL_LIMIT && (!hasTargets || !hasMode)) {
      try {
        if (hasTargets || (tracker as any).reasoning || (tracker as any).aiRecommendation) {
          // Historical/legacy row with analysis/targets but missing mode -> AI Targets.
          if (!hasMode && (hasTargets || (tracker as any).reasoning)) {
            trackerForEval = { ...tracker, analysisMode: ANALYSIS_MODE_AI };
            sqlite?.upsertRecommendationTracker(trackerForEval);
            backfilled++;
          }
        }
        if (!hasTargets) {
          const pred = calculateFallbackRecommendation({
            symbol: tracker.symbol,
            price: Number(tracker.entryPrice ?? tracker.currentPrice ?? 0),
            change: 0,
            changePercent: 0,
            volume: 0,
            screenerNames: Array.isArray((tracker as any).screenerAttribution)
              ? ((tracker as any).screenerAttribution as string[])
              : [],
          } as any);
          trackerForEval = {
            ...tracker,
            analysisMode: ANALYSIS_MODE_PREDICTION,
            aiRecommendation: pred.recommendation,
            confidence: pred.confidence,
            targetPrice: pred.targetPrice,
            stopLoss: pred.stopLoss,
            reasoning: tracker.reasoning ?? pred.reasoning,
            riskFactors: (tracker as any).riskFactors ?? pred.riskFactors,
          };
          sqlite?.upsertRecommendationTracker(trackerForEval);
          backfilled++;
        }
      } catch (e) {
        logger.warn({
          msg: "Perf check: prediction/mode backfill failed (non-fatal)",
          symbol: tracker.symbol,
          trackerId: tracker.id,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }

    const currentPrice = priceMap.get(tracker.symbol);
    if (currentPrice === undefined) {
      skippedNoPrice++;
      const checkedAt = new Date();
      // Stamp lastCheckedAt even when no price is available so "Performance
      // last checked" reflects the actual check run (not a stale prior date),
      // while leaving currentPrice/status unchanged.
      sqlite?.upsertRecommendationTracker({
        ...trackerForEval,
        lastCheckedAt: checkedAt,
      });
      // Best-effort Prisma-backed stamp/backfill for prod topologies where reads
      // come from Prisma and mirror push is delayed/insufficient (non-fatal).
      try {
        if (!isPlanLimitBreakerOpen()) {
          const prismaBackfillData: Record<string, unknown> = { lastCheckedAt: checkedAt };
          if ((trackerForEval as any).analysisMode) prismaBackfillData.analysisMode = (trackerForEval as any).analysisMode;
          if (Number((trackerForEval as any).targetPrice) > 0) prismaBackfillData.targetPrice = Number((trackerForEval as any).targetPrice);
          if (Number((trackerForEval as any).stopLoss) > 0) prismaBackfillData.stopLoss = Number((trackerForEval as any).stopLoss);
          if ((trackerForEval as any).aiRecommendation) prismaBackfillData.aiRecommendation = (trackerForEval as any).aiRecommendation;
          if ((trackerForEval as any).confidence != null) prismaBackfillData.confidence = (trackerForEval as any).confidence;
          await db8.orm.public.RecommendationTracker.where({ id: tracker.id }).update(prismaBackfillData);
        }
      } catch (error) {
        if (!isDbUnavailableError(error)) {
          logger.warn({
            msg: "Perf check: Prisma lastCheckedAt stamp failed for no-price tracker (non-fatal)",
            symbol: tracker.symbol,
            trackerId: tracker.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      logger.warn({
        msg: "No price data found for tracker symbol (lastCheckedAt stamped)",
        symbol: tracker.symbol,
        trackerId: tracker.id,
      });
      continue;
    }

    let newStatus: string | null = null;

    // Check target/SL conditions in priority order (target wins on tie).
    // Direction-aware since v3.6.3: for SELL recommendations the levels are
    // inverted (target below entry, stop above), so the price crossing check
    // must flip too. BUY/HOLD: price >= target → achieved; price <= stop → hit.
    // SELL: price <= target → achieved; price >= stop → hit.
    const isSell = (trackerForEval.aiRecommendation ?? tracker.aiRecommendation) === "SELL";
    const targetPrice = Number(trackerForEval.targetPrice ?? tracker.targetPrice ?? 0);
    const stopLoss = Number(trackerForEval.stopLoss ?? tracker.stopLoss ?? 0);
    const targetReached = targetPrice > 0 && (isSell ? currentPrice <= targetPrice : currentPrice >= targetPrice);
    const stopReached = stopLoss > 0 && (isSell ? currentPrice >= stopLoss : currentPrice <= stopLoss);

    if (targetReached) {
      newStatus = "target_achieved";
      targetAchieved++;
    } else if (stopReached) {
      newStatus = "stop_loss_hit";
      stopLossHit++;
    }

    // Update currentPrice + lastCheckedAt for EVERY tracker — the Performance
    // tab computes return % from currentPrice, so even unchanged trackers must
    // get the freshest close. (There is no stored changePercent column.)
    // Mirror write-through full-row upsert: preserve all columns, overlay the
    // per-run status flip (if any) + freshest close. Prisma is updated only by
    // the 6h push sinks.
    sqlite?.upsertRecommendationTracker({
      ...trackerForEval,
      ...(newStatus ? { status: newStatus } : {}),
      currentPrice,
      lastCheckedAt: new Date(),
    });
    updated++;

    if (newStatus) {
      const previousStatus = tracker.status;

      // Mirror write-through status history (triggerSource: system) — client
      // id + full row; pushed to Prisma by the 6h sink.
      sqlite?.appendRecommendationStatusHistory({
        id: randomUUID(),
        trackerId: tracker.id,
        previousStatus,
        newStatus,
        triggerSource: "system",
        metadata: {
          currentPrice,
          entryPrice: tracker.entryPrice,
          targetPrice: tracker.targetPrice,
          stopLoss: tracker.stopLoss,
          daysSinceCreation: Math.floor(
            (Date.now() - tracker.createdAt.getTime()) / (1000 * 60 * 60 * 24),
          ),
        },
        createdAt: new Date(),
      });

      // Record event
      const emoji = newStatus === "target_achieved" ? "TARGET" : "STOP_LOSS";
      eventLogs.push(
        recordAIEvent("status_change", `[${emoji}] ${tracker.symbol}: ${previousStatus} -> ${newStatus} at price ${currentPrice}`, {
          symbol: tracker.symbol, currentPrice, previousStatus, newStatus,
          entryPrice: tracker.entryPrice, targetPrice: tracker.targetPrice, stopLoss: tracker.stopLoss,
        }).catch((e) => {
          logger.warn({
            msg: "Status change event logging failed",
            symbol: tracker.symbol,
            error: e instanceof Error ? e.message : String(e),
          });
        }),
      );

      logger.info({ msg: "Recommendation status changed", symbol: tracker.symbol, previousStatus, newStatus, currentPrice });
    }
  }

  // Execute batched writes concurrently (chunked to bound concurrency) — only
  // AI event logs remain here (tracker/history rows already in the mirror).
  await runInChunks(eventLogs, 10, (chunk) => Promise.all(chunk));

  // Run the 360-day archival sweep (any status) — snapshots + hard-deletes
  // aged trackers. Idempotent; safe to run every day.
  const archive = await archiveRecommendations();

  // Invalidate the recommendations cache so the web UI and Telegram
  // /recommendations commands reflect updated prices/statuses immediately
  // (otherwise they serve the stale snapshot for up to 23 hours).
  invalidateRecommendationsCache();

  const executionMs = Date.now() - startTime;

  // Record health metric
  await recordMetric({
    metricType: "ai_response_time",
    metricName: "performance_check",
    value: executionMs,
    unit: "ms",
    source: "recommendation_service",
    metadata: {
      checked,
      targetAchieved,
      stopLossHit,
      archived: archive.archived,
    },
  });

  // Run-level audit + unified event (design §3/§8): one RECOMMENDATION_PERFORMANCE_CHECK
  // entry per run so monitoring tabs show the sweep ran even with zero status changes.
  const runMeta = {
    checked,
    updated,
    skippedNoPrice,
    targetAchieved,
    stopLossHit,
    archived: archive.archived,
    executionMs,
  };
  await Promise.allSettled([
    createAuditLog({
      action: "RECOMMENDATION_PERFORMANCE_CHECK",
      resource: "recommendation-tracker",
      method: "SYSTEM",
      path: "system:checkRecommendationPerformance",
      responseStatus: 200,
      responseTime: executionMs,
      metadata: runMeta,
    }),
    recordSystemEvent(
      "performance_check",
      `Performance check completed: ${checked} tracked, ${targetAchieved} target, ${stopLossHit} stop-loss, ${archive.archived} archived`,
      "info",
      runMeta,
    ).catch((e) => {
      logger.warn({
        msg: "Performance check system event failed",
        error: e instanceof Error ? e.message : String(e),
      });
    }),
  ]);

  logger.info({
    msg: "Performance check completed",
    checked,
    updated,
    skippedNoPrice,
    targetAchieved,
    stopLossHit,
    archived: archive.archived,
    executionMs,
  });

  return {
    checked,
    updated,
    skippedNoPrice,
    targetAchieved,
    stopLossHit,
    archived: archive.archived,
    executionTimeMs: executionMs,
  };
}

// ─── Query Helpers ───────────────────────────────────────────────────────

/**
 * Get the latest recommendations for the UI (Today's Picks tab).
 *
 * Returns the most recent completed/failed run with stocks, sorted by screenerCount
 * (stronger signal = more screeners agree). HOLD stocks are INCLUDED — the
 * latest run is surfaced as-is (honest "Last updated" date). Filtering to
 * actionable BUY/SELL picks is a presentation concern (UI pills, broadcast),
 * not a query concern: an all-HOLD run (AI flaky/100% HOLD since Jul 19 on
 * prod) must show today's date + HOLD rows instead of a stale 2-week-old list.
 *
 * BigInt fields (volume) are converted to Number for JSON serialization.
 *
 * Caching (v3.12.0): per-instance in-memory cache validated against a DB run-id
 * fingerprint on every read + a 15-minute TTL backstop. See the function body.
 */
const LATEST_KEY = "recommendations:latest";

// Explicit TTL backstop (15 min). The payload embeds TRACKER state (status
// flips, currentPrice refreshes from the perf check) which has no run-level
// fingerprint, and per-instance memory caches cannot be invalidated
// cross-instance — so 15 min bounds that staleness window. Run-level changes
// (a new daily run, an AI-unavailable failed run) invalidate IMMEDIATELY via
// the fingerprint probe below. (v3.12.0 — was the 23h NodeCache default.)
const LATEST_CACHE_TTL_SECONDS = 15 * 60;

/**
 * v3.49.0 (Spec 29): the ONE predicate that defines "the latest successful run"
 * — shared by BOTH the cache fingerprint and the payload query. Previously the
 * two were inline-duplicated as `status IN (completed, failed)` +
 * `uniqueStocks > 0`, so a run that FAILED while the AI layer was down
 * (`aiProcessed 0` — prod 2026-10-11, run `347d6887…`, runDate 2026-09-04)
 * surfaced as the "latest run" with 100 HOLD picks and a misleading
 * "Last updated" date. A run counts as the latest ONLY when it completed AND
 * the AI layer actually produced verdicts.
 */
const LATEST_RUN_WHERE = {
  status: "completed",
  uniqueStocks: { gt: 0 },
  aiProcessed: { gt: 0 },
} as const;

/** Fingerprint of the two runs that make up the latest-recs payload.
 *
 * Cross-instance staleness guard: the in-memory recommendationsCache is
 * PER-INSTANCE, so `invalidateRecommendationsCache()` only flushes the instance
 * that ran the job — other Netlify instances kept serving a stale run for up
 * to 23h (prod 2026-08-16: old 3d221cfe payload at 12:14/12:38/12:49 while the
 * fresh instance served 998ff24a at 12:52). When a cached entry exists we
 * re-probe the DB for the two run ids (cheap index-only selects on runDate)
 * and serve the cache only if they still match.
 */
async function getLatestRunFingerprint(): Promise<{ runId: string | null; newestRunId: string | null }> {
  const [run, newestRun] = await Promise.all([
    db8.orm.public.DailyRecommendationRun
      .select("id")
      .where({ status: "completed" })
      .where((r) => r.uniqueStocks.gt(0))
      .where((r) => r.aiProcessed.gt(0))
      .orderBy((r) => r.runDate.desc())
      .first(),
    db8.orm.public.DailyRecommendationRun
      .select("id")
      .orderBy((r) => r.runDate.desc())
      .first(),
  ]);
  return { runId: run?.id ?? null, newestRunId: newestRun?.id ?? null };
}

interface LatestCacheEntry {
  runId: string | null;
  newestRunId: string | null;
  data: LatestRecommendations;
}

export async function getLatestRecommendations(): Promise<LatestRecommendations> {
  // Cache-first, but VALIDATED: only serve the cached payload when its run-id
  // fingerprint still matches the DB. A new run completing on ANY instance
  // (or a zero-pick AI-unavailable failure) therefore refreshes every
  // instance's cache on the next read instead of after up to 23h.
  const cached = recommendationsCache.get<LatestCacheEntry>(LATEST_KEY);
  if (cached) {
    try {
      const fingerprint = await getLatestRunFingerprint();
      if (
        cached.runId === fingerprint.runId &&
        cached.newestRunId === fingerprint.newestRunId
      ) {
        logger.debug({
          msg: "Latest recommendations served from validated cache",
          runId: fingerprint.runId,
        });
        return cached.data;
      }
      logger.debug({
        msg: "Latest recommendations cache stale — refetching",
        cachedRunId: cached.runId,
        dbRunId: fingerprint.runId,
        cachedNewestRunId: cached.newestRunId,
        dbNewestRunId: fingerprint.newestRunId,
      });
    } catch (fingerprintErr) {
      // DB unavailable (plan limit / connection error) — serve stale cache
      // rather than returning 500. The cache entry may be slightly outdated
      // but is infinitely better than a broken page.
      if (isDbUnavailableError(fingerprintErr)) {
        logger.warn({
          msg: "Latest recommendations: DB unavailable for fingerprint — serving stale cache",
          error: fingerprintErr instanceof Error ? fingerprintErr.message : String(fingerprintErr),
        });
        return cached.data;
      }
      throw fingerprintErr;
    }
  }

  // Honest latest-run selection: ONE query — the latest COMPLETED run whose AI
  // stage actually produced verdicts (LATEST_RUN_WHERE, shared with the cache
  // fingerprint, v3.49.0). NO verdict filter on the stocks: all results
  // (incl. HOLD) are returned so the "Last updated" date always reflects the
  // newest successful run (v3.10.1).
  try {
    const latestRun = await db8.orm.public.DailyRecommendationRun
      // v3.28.4: the in-memory fingerprint guard above already returns early on hit.
      .include("stocks", (s) =>
        s.orderBy((st) => st.screenerCount.desc()).include("tracker"),
      )
      .where({ status: "completed" })
      .where((r) => r.uniqueStocks.gt(0))
      .where((r) => r.aiProcessed.gt(0))
      .orderBy((r) => r.runDate.desc())
      .first();

    // Overall newest run (even one with zero picks — a v3.11.1 AI-unavailable
    // failure). Lets the client show "AI unavailable on <latestRunDate> —
    // showing picks from <runDate>" while still displaying the last good run.
    const newestRun = await db8.orm.public.DailyRecommendationRun
      .select("id", "runDate", "status")
      .orderBy((r) => r.runDate.desc())
      .first();

    // Convert BigInt fields to Number for JSON serialization
    const serializedStocks = ((latestRun as RunWithStocks | null)?.stocks ?? []).map((s) => ({
      ...s,
      volume: s.volume != null ? Number(s.volume) : null,
    }));

    const result: LatestRecommendations = {
      run: latestRun as RunWithStocks | null,
      stocks: serializedStocks as unknown as StockWithTracker[],
      latestRun: newestRun,
      lastSuccessfulRunDate: latestRun?.runDate ? latestRun.runDate.toISOString() : null,
    };

    // Store in cache (validated on read by run-id fingerprint + 15-min TTL
    // backstop — see getLatestRecommendations doc).
    if (result.run) {
      const entry: LatestCacheEntry = {
        runId: latestRun?.id ?? null,
        newestRunId: newestRun?.id ?? null,
        data: result,
      };
      recommendationsCache.set(LATEST_KEY, entry, LATEST_CACHE_TTL_SECONDS);
      logger.debug({ msg: "Latest recommendations cached", stockCount: result.stocks.length });
    }

    return result;
  } catch (dbErr) {
    // DB completely unavailable — return empty results (not 500).
    // The API route wraps this in { success: true, stocks: [] }.
    if (isDbUnavailableError(dbErr)) {
      logger.warn({
        msg: "Latest recommendations: DB unavailable — returning empty results",
        error: dbErr instanceof Error ? dbErr.message : String(dbErr),
      });
      return { run: null, stocks: [], latestRun: null, lastSuccessfulRunDate: null };
    }
    throw dbErr;
  }
}

/**
 * Get historical recommendation runs with pagination.
 * Includes individual stocks per run for the History tab.
 * BigInt fields (volume) are converted to Number for JSON serialization.
 *
 * Results are cached. Call {@link invalidateRecommendationsCache} after a
 * new run completes to force a refresh.
 *
 * @param options.limit   Max runs to return (default 30)
 * @param options.offset  Skip N runs (default 0)
 */
function historyCacheKey(limit: number, offset: number) {
  return `recommendations:history:${limit}:${offset}`;
}

export async function getRecommendationHistory(options: {
  limit?: number;
  offset?: number;
} = {}): Promise<
  Awaited<ReturnType<typeof db8.orm.public.DailyRecommendationRun.all>>
> {
  const limit = options.limit ?? 30;
  const offset = options.offset ?? 0;
  const key = historyCacheKey(limit, offset);

  const cached = recommendationsCache.get(key);
  if (cached) {
    logger.debug({ msg: "Recommendation history served from cache", key });
    return cached as Awaited<ReturnType<typeof db8.orm.public.DailyRecommendationRun.all>>;
  }

  const runs = await db8.orm.public.DailyRecommendationRun
    .include("stocks", (s) => s.orderBy((st) => st.screenerCount.desc()))
    .orderBy((r) => r.runDate.desc())
    .limit(limit)
    .offset(offset)
    .all();

  // Convert BigInt fields to Number for JSON serialization
  const result = runs.map((run) => ({
    ...run,
    stocks: run.stocks.map((s) => ({
      ...s,
      volume: s.volume != null ? Number(s.volume) : null,
    })),
  })) as typeof runs;

  // Cache (shorter TTL — 6hr for history since it's updated less frequently)
  recommendationsCache.set(key, result, 21600);

  return result;
}

/**
 * Invalidate the recommendations cache.
 * Call this after a new daily run completes so the next API request
 * fetches fresh data from the database.
 */
export function invalidateRecommendationsCache(): void {
  recommendationsCache.flushAll();
  logger.info({ msg: "Recommendations cache invalidated" });
}

/**
 * v3.49.0 (Spec 29): one-shot corrective sweep for legacy failed runs that
 * carry raw screener picks but were never AI-processed (prod 2026-10-11:
 * run `347d6887…`, runDate 2026-09-04, status "failed", uniqueStocks 100,
 * aiProcessed 0 — it shadowed good runs because the old read predicate
 * selected `status in [completed, failed] AND uniqueStocks > 0`).
 *
 * The sweep zeroes ONLY the pivot `uniqueStocks` on those rows — the stocks
 * journal rows are KEPT (referenced by explicit runId from History/Performance)
 * so nothing else breaks. Runs stop passing `uniqueStocks > 0` selection, the
 * predicate (now `status completed + aiProcessed > 0`) can never surface them,
 * and the cache is invalidated so every instance re-reads.
 *
 * Idempotent by construction: a second call matches nothing → `repaired: 0`.
 * Completed runs and partial-AI-failed runs (`aiProcessed > 0`) are untouched.
 * Never throws — returns `{ repaired: 0 }` and logs the error.
 */
export async function repairFailedRunsWithPicks(): Promise<{ repaired: number }> {
  try {
    const count = await db8.orm.public.DailyRecommendationRun
      .where({ status: "failed", aiProcessed: 0 })
      .where((r) => r.uniqueStocks.gt(0))
      .updateAndCount({ uniqueStocks: 0 });
    if (count > 0) {
      invalidateRecommendationsCache();
      logger.warn({
        msg: "Legacy failed runs repaired (pivot zeroed)",
        repaired: count,
      });
    } else {
      logger.info({ msg: "Repair sweep: nothing to repair", repaired: 0 });
    }
    return { repaired: count };
  } catch (error) {
    logger.error({
      msg: "Repair sweep failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return { repaired: 0 };
  }
}

// ─── Spec 30: freshness / next-run surfacing ────────────────────────────────
//
// The daily recommendations cron is weekday-only (`30 4 * * 1-5`, 10:00 IST
// Mon–Fri). That is CORRECT (NSE is closed on weekends), but a weekend viewer
// previously saw a month-old "Last updated" with no explanation. These helpers
// let the API + UI be honest: "next run <when>" + a neutral staleness banner,
// never a red error. They are additive — the run itself is unchanged.

/**
 * Human-readable schedule descriptor. Single source of truth for the API
 * (`scheduleCron`) and the UI copy (Spec 30 §4A).
 */
export const RECOMMENDATION_CRON_DISPLAY = "30 4 * * 1-5 (Mon-Fri)";

/**
 * A run is STALE when the newest successful run is older than this window.
 * Default 48h — a Friday run viewed Sunday is "stale by elapsed time", which
 * the UI states in neutral terms (not an error). Env: `RECS_STALE_AFTER_MS`.
 */
const RECS_STALE_AFTER_MS = (() => {
  const raw = Number(process.env.RECS_STALE_AFTER_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 48 * 60 * 60_000;
})();

/**
 * Pure staleness test shared by `computeFreshnessFields` and the API route's
 * cache-hit patch (Spec 30 §13: an O(1) recompute with no DB read). Exported so
 * the route never duplicates the threshold/env logic.
 */
export function computeIsStale(lastUpdatedAt: string | null | undefined, now: Date = new Date()): boolean {
  const lastMs = lastUpdatedAt ? Date.parse(lastUpdatedAt) : NaN;
  return !Number.isFinite(lastMs) || now.getTime() - lastMs > RECS_STALE_AFTER_MS;
}

/** Start of the UTC calendar day containing `now`. */
function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Next scheduled fire of the recommendations cron. Prefers the system cron
 * row's `nextRun`; falls back to computing it from the expression. Never throws.
 */
export async function getNextRunAt(): Promise<Date | null> {
  try {
    const row = await db8.orm.public.CronJob
      .select("nextRun")
      .where({ name: RECOMMENDATION_CRON_NAME })
      .first();
    if (row?.nextRun instanceof Date) return row.nextRun;
  } catch (error) {
    logger.warn({
      msg: "getNextRunAt: cron row read failed — computing from expression",
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    return calculateNextRun(RECOMMENDATION_CRON_EXPR, getCronFrom());
  } catch (error) {
    logger.warn({
      msg: "getNextRunAt: calculateNextRun failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * ISO date of the newest COMPLETED run with AI verdicts (the honest "last
 * SUCCESSFUL update"), or null. Same predicate as the latest-run payload so the
 * field can never disagree with the displayed run. DB-unavailable → null.
 */
async function getLastSuccessfulRunDate(): Promise<string | null> {
  try {
    const row = await db8.orm.public.DailyRecommendationRun
      .select("runDate")
      .where({ status: "completed" })
      .where((r) => r.uniqueStocks.gt(0))
      .where((r) => r.aiProcessed.gt(0))
      .orderBy((r) => r.runDate.desc())
      .first();
    return row?.runDate ? row.runDate.toISOString() : null;
  } catch (error) {
    if (isDbUnavailableError(error)) {
      logger.warn({ msg: "getLastSuccessfulRunDate: DB unavailable — null" });
      return null;
    }
    throw error;
  }
}

/** Freshness payload returned to the API (all fields always present). */
export interface RecommendationFreshness {
  nextRunAt: string | null;
  lastUpdatedAt: string | null;
  isStale: boolean;
  scheduleCron: string;
}

/**
 * Compute the freshness fields for the recommendations API (Spec 30 §4A).
 * Never throws — on any failure returns nulls + `isStale: false` so a
 * freshness-info problem can never 500 the reads.
 */
export async function computeFreshnessFields(
  now: Date = new Date()
): Promise<RecommendationFreshness> {
  const scheduleCron = RECOMMENDATION_CRON_DISPLAY;
  try {
    const [nextRunAt, lastUpdatedAt] = await Promise.all([
      getNextRunAt(),
      getLastSuccessfulRunDate(),
    ]);
    return {
      nextRunAt: nextRunAt ? nextRunAt.toISOString() : null,
      lastUpdatedAt,
      isStale: computeIsStale(lastUpdatedAt, now),
      scheduleCron,
    };
  } catch (error) {
    logger.warn({
      msg: "computeFreshnessFields failed — returning defaults",
      error: error instanceof Error ? error.message : String(error),
    });
    return { nextRunAt: null, lastUpdatedAt: null, isStale: false, scheduleCron };
  }
}

/**
 * Whether a COMPLETED + AI-processed run exists for the current UTC day. Used
 * ONLY by the day-level catch-up guard (Spec 30 §4A). DB-unavailable →
 * fail-open `false` (catch-up may then enqueue; the degraded engine owns that
 * path) — logged at warn.
 */
export async function hasSuccessfulRunToday(now: Date = new Date()): Promise<boolean> {
  try {
    const count = (await db8.orm.public.DailyRecommendationRun
      .where({ status: "completed" })
      .where((r) => r.aiProcessed.gt(0))
      .where((r) => r.runDate.gte(startOfUtcDay(now)))
      .aggregate((a) => ({ n: a.count() }))).n;
    return count > 0;
  } catch (error) {
    logger.warn({
      msg: "hasSuccessfulRunToday: DB unavailable — fail-open false",
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * Get detailed recommendation history for a specific stock.
 *
 * Includes the long-lived tracker, all per-run stock entries, and
 * status change history.
 *
 * @param symbol  NSE stock symbol (e.g. "RELIANCE")
 */
export async function getStockRecommendationDetail(symbol: string): Promise<{
  tracker: Awaited<ReturnType<typeof db8.orm.public.RecommendationTracker.first>>;
  history: Awaited<
    ReturnType<typeof db8.orm.public.DailyRecommendationStock.all>
  >;
}> {
  const normalizedSymbol = symbol.toUpperCase();

  const tracker = await db8.orm.public.RecommendationTracker
    .where({ symbol: normalizedSymbol })
    .include("dailyStocks", (d) => d.orderBy((s) => s.createdAt.desc()).limit(30))
    .include("statusHistory", (h) => h.orderBy((s) => s.createdAt.desc()))
    .orderBy((r) => r.createdAt.desc())
    .first();

  return {
    tracker,
    history: tracker?.dailyStocks ?? [],
  };
}

// ─── Internal Helpers ────────────────────────────────────────────────────

/**
 * Upsert a RecommendationTracker for a stock found by screeners.
 *
 * Uses the unique constraint [symbol, createdAt] to avoid duplicates
 * within the same day. If a tracker already exists for today, updates
 * its price and screener attribution.
 */
async function upsertTracker(
  result: ScreenerResult,
  todayMidnight: Date,
): Promise<{ id: string; entryPrice: number }> {
  try {
    // Try to find an existing tracker for today
    const existing = await db8.orm.public.RecommendationTracker
      .where({ symbol: result.symbol })
      .where((r) => r.createdAt.gte(todayMidnight))
      .first();

    if (existing) {
      // Update existing tracker for today
      const updated = await db8.orm.public.RecommendationTracker
        .where({ id: existing.id })
        .select("id", "entryPrice")
        .update({
          currentPrice: result.price,
          screenerAttribution: result.screenerNames,
        });
      return { id: updated!.id, entryPrice: Number(updated!.entryPrice) };
    }

    // Create new tracker
    const created = await db8.orm.public.RecommendationTracker
      .select("id", "entryPrice")
      .create({
        symbol: result.symbol,
        entryPrice: result.price,
        currentPrice: result.price,
        targetPrice: Math.round(result.price * DEFAULT_TARGET_MULTIPLIER * 100) / 100,
        stopLoss: Math.round(result.price * DEFAULT_STOP_LOSS_MULTIPLIER * 100) / 100,
        timeHorizon: "medium",
        confidence: Math.min(50 + result.screenerCount * 10, 100),
        aiRecommendation: "HOLD",
        screenerAttribution: result.screenerNames,
      });
    return { id: created.id, entryPrice: Number(created.entryPrice) };
  } catch (e) {
    // Handle race condition: if create fails due to unique constraint,
    // try to find and return the existing record
    logger.warn({
      msg: "Tracker upsert failed, retrying lookup",
      symbol: result.symbol,
      error: e instanceof Error ? e.message : String(e),
    });

    const fallback = await db8.orm.public.RecommendationTracker
      .where({ symbol: result.symbol })
      .where((r) => r.createdAt.gte(todayMidnight))
      .first();

    if (fallback) {
      return { id: fallback.id, entryPrice: Number(fallback.entryPrice) };
    }

    throw e;
  }
}

/**
 * Get midnight UTC for today (start of day for date-based queries).
 */
function getTodayMidnight(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );
}

/**
 * Sort de-duplicated screener results by market cap (descending) and cap
 * to the given limit. Stocks without market cap data sort last.
 *
 * @param results Full de-duplicated screener results (can be 600+).
 * @param limit Maximum number of stocks to return.
 * @returns Top `limit` entries by market cap.
 */
function selectTopByMarketCap(
  results: ScreenerResult[],
  limit: number,
): ScreenerResult[] {
  if (results.length <= limit) {
    return results;
  }

  // Sort by market cap descending; undefined/NaN sorts last
  const sorted = [...results].sort((a, b) => {
    const aCap = a.marketCap ?? 0;
    const bCap = b.marketCap ?? 0;
    return bCap - aCap;
  });

  const kept = sorted.slice(0, limit);

  logger.info({
    msg: "Selected top stocks by market cap for AI analysis",
    total: sorted.length,
    kept: kept.length,
    dropped: sorted.length - kept.length,
  });

  return kept;
}

/**
 * Rank AI-analyzed stocks by confidence (descending) and cap to the given limit.
 * Only BUY/SELL recommendations are ranked; HOLDs are excluded from the top picks.
 *
 * @param results AI-analyzed stocks with verdicts.
 * @param limit Maximum number of actionable stocks to return.
 * @returns Top `limit` actionable entries by confidence, then by screenerCount.
 */
function rankActionableByConfidence(
  results: StockAnalysisResult[],
  limit: number,
): StockAnalysisResult[] {
  // Separate actionable (BUY/SELL) from HOLDs
  const actionable = results.filter(
    (r) =>
      r.success &&
      r.aiRecommendation.recommendation !== "HOLD",
  );

    // Sort by confidence descending, tiebreak by screener agreement
    actionable.sort((a, b) => {
      const confDiff = b.aiRecommendation.confidence - a.aiRecommendation.confidence;
      if (confDiff !== 0) return confDiff;
      return b.screenerNames.length - a.screenerNames.length;
    });

  const kept = actionable.slice(0, limit);

  logger.info({
    msg: "Ranked actionable picks by confidence",
    actionableCount: actionable.length,
    heldCount: results.filter((r) => r.aiRecommendation.recommendation === "HOLD").length,
    topPicks: kept.length,
    dropped: actionable.length - kept.length,
  });

  return kept;
}

/**
 * Run async operations in bounded-concurrency chunks.
 *
 * Splits `items` into chunks of at most `chunkSize` and awaits each chunk
 * sequentially. This replaces interactive $transaction() blocks for batches
 * of independent writes — each write stays atomic, concurrency is bounded
 * (so we don't overwhelm the DB / Prisma Accelerate), and there is no
 * interactive-transaction timeout to exceed.
 *
 * @param items The operations to run (as Promises or thunks).
 * @param chunkSize Max number of operations to run concurrently.
 * @param executor Optional per-chunk executor (defaults to Promise.all).
 */
async function runInChunks<T>(
  items: T[],
  chunkSize: number,
  executor: (chunk: T[]) => Promise<unknown> = (chunk) => Promise.all(chunk),
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    await executor(chunk);
  }
}
