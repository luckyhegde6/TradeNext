// lib/services/worker/worker-service.ts
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { getIndexStocks, syncStocksToDatabase } from "@/lib/index-service";
import { logTaskEvent } from "@/lib/services/worker/task-orchestrator";
import { recordCronRun, SYSTEM_JOB_NAME_BY_TASK_TYPE } from "@/lib/services/recommendationCronService";
import { parseActionPurpose } from "@/lib/services/corpActionPurpose";

/**
 * Worker Service - Handles execution of various worker tasks
 */

export interface WorkerTaskData {
  taskType: string;
  payload?: Record<string, unknown>;
}

/**
 * Execute a worker task based on its type
 */
export async function executeTask(taskId: string, taskType: string, payload?: Record<string, unknown>): Promise<{ success: boolean; result?: unknown; error?: string }> {
  logger.info({ msg: "Executing task", taskId, taskType });

  try {
    await logTaskEvent(taskId, "task_started", `Executing ${taskType}`);
    let result: unknown;

    switch (taskType) {
      // Cron task types
      case "stock_sync":
        result = await executeStockSync(payload);
        break;
      case "corp_actions":
        result = await executeCorpActionsSync(payload);
        break;
      case "alert_check":
        result = await executeAlertCheck(payload);
        break;
      case "screener":
        result = await executeScreener(payload);
        break;
      case "recommendations":
        result = await executeRecommendations(taskId, payload);
        break;
      case "recommendation_performance":
        result = await executeRecommendationPerformance(payload, taskId);
        break;
      case "swing_performance":
        result = await executeSwingPerformance(payload);
        break;
      case "ai_connection_test":
        result = await executeAiConnectionTest(payload);
        break;
      case "historical_price_sync":
        result = await executeHistoricalPriceSync(payload);
        break;
      case "market_scan":
        result = await executeMarketScan(payload);
        break;
      case "ipo_analysis_prewarm":
        result = await executeIpoAnalysisPrewarm(payload);
        break;
      case "ipo_analysis_cleanup":
        result = await executeIpoAnalysisCleanup(payload);
        break;
      case "market_data":
        result = await executeMarketDataSync(payload);
        break;
      case "market_data_fetch":
        result = await executeMarketDataSync(payload);
        break;
      case "corp_actions_fetch":
        result = await executeCorpActionsSync(payload);
        break;
      case "events_fetch":
        result = await executeEventsSync(payload);
        break;
      case "news_fetch":
        result = await executeNewsSync(payload);
        break;
      case "announcement_fetch":
        result = await executeAnnouncementsSync(payload);
        break;
      case "screener_sync":
        result = await executeScreenerSync(payload);
        break;
      // Async task types
      case "csv_processing":
        result = await executeCsvProcessing(taskId, payload);
        break;
      case "historical_sync":
        result = await executeMarketDataSync(payload);
        break;
      case "data_sync":
        result = await executeStockSync(payload);
        break;
      // Regular task types
      case "password_reset":
        result = await executePasswordReset(taskId, payload);
        break;
      case "notification_broadcast":
        result = await executeNotificationBroadcast(taskId, payload);
        break;
      case "announcement_mgmt":
        result = await executeAnnouncementMgmt(taskId, payload);
        break;
      case "maintenance":
        result = await executeMaintenance(taskId, payload);
        break;
      case "cleanup":
        result = await executeMaintenance(taskId, payload);
        break;
      // F-Score task types
      case "fscore_calc":
        result = await executeFScoreCalculation(payload);
        break;
      case "fscore_batch":
        result = await executeFScoreBatch(payload);
        break;
      case "fscore_single":
        result = await executeFScoreSingle(payload);
        break;
      // Google Sheets re-scan (Spec 27)
      case "google_sheets_rescan":
        result = await executeGoogleSheetsRescan(payload);
        break;
      case "deploy_prep":
        result = await executeDeployPrep(taskId, payload);
        break;
      default:
        throw new Error(`Unknown task type: ${taskType}`);
    }

    await logTaskEvent(taskId, "task_completed", `Task ${taskType} completed successfully`, { result });
    logger.info({ msg: "Task completed successfully", taskId, taskType });
    await recordSystemRunOutcome(taskId, taskType, true);
    return { success: true, result };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await logTaskEvent(taskId, "task_failed", `Task ${taskType} failed: ${errorMessage}`);
    logger.error({ msg: "Task execution failed", taskId, taskType, error: errorMessage });
    await recordSystemRunOutcome(taskId, taskType, false);
    return { success: false, error: errorMessage };
  }
}

/**
 * v3.11.0 ledger outcome writer. The in-process cron daemon spawns scheduled
 * runs via spawnCronTask (runCount +1 + nextRun advanced at spawn) so only
 * the success/failure outcome is recorded here (skipSpawnCounted). Manual
 * admin runs (no cronJobId) are counted by recordManualRunLedger on the
 * workers route — skip them to avoid double counting. Non-fatal.
 *
 * SYSTEM_JOB_NAME_BY_TASK_TYPE (recommendationCronService) maps every system
 * task type so successCount / failureCount are kept honest for all four
 * system jobs (previously only recommendations + recommendation_performance
 * were recorded; market_data and ai_connection_test stayed 0 forever).
 */
export async function recordSystemRunOutcome(taskId: string, taskType: string, success: boolean): Promise<void> {
  const jobName = SYSTEM_JOB_NAME_BY_TASK_TYPE[taskType] ?? null;
  if (!jobName) return;
  try {
    const task = await db8.orm.public.WorkerTask
      .select("cronJobId", "status")
      .first({ id: taskId });
    // v3.37.0 (issue #119): only record while the task is still RUNNING. The
    // engine's timeout path and the stale-task reaper now record the outcome
    // themselves (BEFORE their failed-status write); a late background
    // continuation of executeTask() finishes afterwards and must skip here so
    // the ledger is never double-counted for one run.
    if (task?.cronJobId && task.status === "running") {
      await recordCronRun(jobName, success, { skipSpawnCounted: true });
    }
  } catch (error) {
    logger.warn({ msg: "Failed to record system run outcome (non-fatal)", taskId, taskType, error });
  }
}

/**
 * Daily Stock Sync - Syncs stocks from NSE
 */
export async function executeStockSync(payload?: Record<string, unknown>): Promise<unknown> {
  const indexName = (payload?.indexName as string) || "NIFTY TOTAL MARKET";

  logger.info({ msg: "Starting stock sync", indexName, payload });

  // Ensure indexName is a string to prevent .replace() errors
  if (typeof indexName !== 'string') {
    logger.error({ msg: "Invalid indexName type", indexName: typeof indexName });
    throw new Error(`Invalid indexName: expected string, got ${typeof indexName}`);
  }

  // Fetch stocks from NSE
  const stocks = await getIndexStocks(indexName);

  if (!stocks || stocks.length === 0) {
    throw new Error(
      `No stocks fetched from NSE for index "${indexName}" (stock sync). ` +
        "Verify NSE endpoint availability and index name."
    );
  }

  // Sync to database
  const syncResult = await syncStocksToDatabase(stocks);

  if (!syncResult.success) {
    throw new Error(syncResult.message || "Stock sync failed");
  }

  // v3.28.0 SQLite-first mirror: write the fetched stock list into SQLite so
  // the stock read path serves from the (cached) SQLite mirror, then instant-
  // promote to Prisma. Non-fatal — Prisma is the shared truth and the mirror
  // is best-effort.
  try {
    const sqlite = await import("@/lib/sqlite");
    for (const s of stocks) {
      const symbol = s.symbol || s.SYMBOL;
      if (!symbol) continue;
      sqlite.cacheSymbol({
        symbol,
        companyName: s.meta?.companyName || s.companyName || s.company_name || s.issuerName || s.symbol,
        series: s.series || s.SERIES || "EQ",
        isActive: true,
        lastUpdated: new Date().toISOString(),
      });
    }
  } catch (err) {
    logger.warn({ msg: "Stock sync: SQLite mirror write failed (non-fatal)", error: err instanceof Error ? err.message : String(err) });
  }

  logger.info({ msg: "Stock sync completed", count: stocks.length, synced: syncResult.synced });

  return {
    indexName,
    totalFetched: stocks.length,
    synced: syncResult.synced,
    errors: syncResult.errors,
    total: syncResult.total,
  };
}

/**
 * Corporate Actions Sync - Syncs corporate actions from NSE
 */
/**
 * Parse purpose string to determine action type
 */
async function executeCorpActionsSync(payload?: Record<string, unknown>): Promise<unknown> {
  const { getIndexCorporateActions } = await import("@/lib/index-service");

  logger.info({ msg: "Starting corporate actions sync" });

  // Use NIFTY 50 as default index for corporate actions
  const indexName = (payload?.indexName as string) || "NIFTY 50";
  const actions = await getIndexCorporateActions(indexName);

  // Save to database
  let created = 0;
  let updated = 0;

  for (const action of actions) {
    try {
      // Parse the purpose to determine action type
      const { actionType, dividendAmount } = parseActionPurpose(action.purpose || "");
      
      // Parse exDate
      const exDate = action.exDate ? new Date(action.exDate) : null;
      if (!exDate || isNaN(exDate.getTime())) {
        continue; // Skip records without valid exDate
      }

      const existingAction = await db8.orm.public.CorporateAction
        .where({ symbol: action.symbol, actionType, exDate })
        .first();
      if (existingAction) {
        await db8.orm.public.CorporateAction.where({ id: existingAction.id }).update({
          subject: action.purpose,
          actionType: actionType,
          dividendPerShare: dividendAmount == null ? undefined : String(dividendAmount),
        });
      } else {
        await db8.orm.public.CorporateAction.create({
          symbol: action.symbol,
          companyName: action.companyName || action.symbol,
          series: action.series || "EQ",
          subject: action.purpose,
          actionType: actionType,
          exDate: exDate,
          recordDate: action.recordDate ? new Date(action.recordDate) : null,
          source: "nse",
          dividendPerShare: dividendAmount == null ? null : String(dividendAmount),
        });
      }
      updated++;
    } catch (error) {
      logger.warn({ msg: "Error syncing corporate action", symbol: action.symbol, error });
      created++;
    }
  }

  // v3.28.0 SQLite-first mirror: write the fetched corporate actions into
  // SQLite so the corp-actions read path serves SQLite-first, then instant-
  // promote to Prisma. Non-fatal.
  try {
    const sqlite = await import("@/lib/sqlite");
    const mirrored = (actions as any[])
      .filter((a) => a.symbol && a.exDate)
      .map((a) => {
        const { actionType, dividendAmount } = parseActionPurpose(a.purpose || "");
        return {
          symbol: a.symbol,
          company_name: a.companyName || a.symbol,
          series: a.series || "EQ",
          subject: a.purpose,
          action_type: actionType,
          ex_date: a.exDate ? new Date(a.exDate).toISOString() : null,
          record_date: a.recordDate ? new Date(a.recordDate).toISOString() : null,
          dividend_per_share: dividendAmount ?? null,
          source: "nse",
        };
      });
    sqlite.cacheCorporateActions(mirrored);
  } catch (err) {
    logger.warn({ msg: "Corporate actions: SQLite mirror write failed (non-fatal)", error: err instanceof Error ? err.message : String(err) });
  }

  logger.info({ msg: "Corporate actions sync completed", total: actions.length, created, updated });

  return { total: actions.length, created, updated };
}

/**
 * Historical Price Sync - backfills/refreshes N-day EQ bars into daily_prices
 * (fixes the Swing indicators "—" data gap: market-sync syncs the stock LIST
 * but not prices). Idempotent upserts; per-symbol error tolerance. Manual
 * triggers default to dry-run — pass `dryRun: false` to actually write.
 */
export async function executeHistoricalPriceSync(payload?: Record<string, unknown>): Promise<unknown> {
  const { syncHistoricalPrices } = await import("@/lib/services/historicalPriceSyncService");
  logger.info({ msg: "Starting historical price sync" });

  const result = await syncHistoricalPrices({
    symbols: Array.isArray(payload?.symbols) ? (payload!.symbols as string[]) : undefined,
    days: typeof payload?.days === "number" ? payload.days : undefined,
    from: typeof payload?.from === "string" ? payload.from : undefined,
    to: typeof payload?.to === "string" ? payload.to : undefined,
    maxSymbols: typeof payload?.maxSymbols === "number" ? payload.maxSymbols : undefined,
    dryRun: typeof payload?.dryRun === "boolean" ? payload.dryRun : true,
    maxDurationMs: typeof payload?.maxDurationMs === "number" ? payload.maxDurationMs : undefined,
  });

  if (result.errors.length > 0) {
    logger.warn({ msg: "Historical price sync completed with per-symbol errors", errorCount: result.errors.length });
  }
  return result;
}

/**
 * Market Scan (Spec 55) - snapshot NSE movers, compute prediction targets and
 * persist one idempotent slot per trading day/slot. runMarketScan owns the
 * market-day/market-open guard, so a tick outside market hours is a no-op.
 * Errors are logged and rethrown so the task is marked failed (executeTask
 * catches them - the worker never crashes).
 */
export async function executeMarketScan(_payload?: Record<string, unknown>): Promise<unknown> {
  logger.info({ msg: "Starting market scan" });
  try {
    const { runMarketScan } = await import("@/lib/services/market-scan/service");
    const result = await runMarketScan();
    logger.info({ msg: "Market scan finished", ...result });
    return result;
  } catch (error) {
    logger.error({ msg: "Market scan failed", error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

/**
 * Screener Sync - Full TradingView scan status daily snapshot
 */
export async function executeScreenerSync(payload?: Record<string, unknown>): Promise<unknown> {
  const { syncDailyScreener } = await import("@/lib/services/worker/screener-service");
  logger.info({ msg: "Starting full screener sync task" });

  const result = await syncDailyScreener();

  if (!result.success) {
    throw new Error(result.message || "Screener sync failed");
  }

  return { recordCount: result.recordCount, message: result.message };
}

/**
 * Google Sheets re-scan (Spec 27) — runs a `screener`/`custom` re-scan on the
 * worker queue instead of inside the HTTP request.
 *
 * The route that used to run the scan synchronously got killed by the gateway on
 * a slow `forceRefresh` pass (502). It now enqueues this task and the console
 * polls the task result. The scan itself is unchanged — `rescanService` still owns
 * it.
 *
 * THROWS on any failure so the engine marks the task `failed`: a re-scan either
 * ran or it did not, and `completed` must never be a lie. `rescanService` RETURNS
 * its errors rather than throwing, so a failed outcome is converted to a throw
 * here.
 */
export async function executeGoogleSheetsRescan(payload?: Record<string, unknown>): Promise<unknown> {
  const { RESCAN_ROW_LIMIT, rescanScreener, rescanCustomConfig } = await import(
    "@/lib/services/googleSheets/rescanService"
  );

  const tab = payload?.tab;
  if (tab !== "screener" && tab !== "custom") {
    throw new Error(`google_sheets_rescan: invalid tab ${String(tab)} (expected "screener" or "custom")`);
  }

  logger.info({ msg: "Starting Google Sheets re-scan", tab });

  const outcome =
    tab === "screener"
      ? await rescanScreener({
          categoryId: typeof payload?.categoryId === "string" ? payload.categoryId : undefined,
          templateIds: Array.isArray(payload?.templateIds) ? (payload.templateIds as string[]) : undefined,
          tvFallbackLimit: RESCAN_ROW_LIMIT,
        })
      : await rescanCustomConfig(readRescanConfigId(payload));

  if (!outcome.ok) {
    throw new Error(`Google Sheets re-scan failed (${outcome.reason}): ${outcome.error}`);
  }

  logger.info({
    msg: "Google Sheets re-scan complete",
    tab: outcome.tab,
    appended: outcome.appended,
    total: outcome.total,
    executionMs: outcome.executionMs,
    delegatedExport: outcome.delegatedExport,
  });
  return {
    ok: true,
    tab: outcome.tab,
    appended: outcome.appended,
    total: outcome.total,
    executionMs: outcome.executionMs,
    delegatedExport: outcome.delegatedExport,
    rowLimit: RESCAN_ROW_LIMIT,
  };
}

/**
 * Per-step timeouts for deploy prep. Worst case 5 min, far below the 45-min
 * stale-task reaper, so a hung step fails the task with a clear message
 * instead of pinning a worker slot.
 */
const DEPLOY_PREP_STEP_TIMEOUT_MS = {
  flushWriteBehind: 2 * 60_000,
  ensureSqliteBackup: 60_000,
  syncFromPrisma: 2 * 60_000,
} as const;

/** Bound one deploy-prep step, log its duration, and always clear the timer. */
async function runDeployPrepStep<T>(step: string, timeoutMs: number, run: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`deploy prep: ${step} timed out after ${timeoutMs / 60_000} min`)),
          timeoutMs,
        );
      }),
    ]);
    logger.info({ msg: "Deploy prep step complete", step, durationMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    logger.warn({
      msg: "Deploy prep step failed",
      step,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Deploy prep - async wrapper to flush write-behind logs and refresh SQLite mirror
 * (prevents serverless HTTP timeout by running in background worker)
 */
export async function executeDeployPrep(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  const { isPlanLimitBreakerOpen } = await import("@/lib/db-utils");
  const { flushWriteBehind, ensureSqliteBackup } = await import("@/lib/sqlite");
  const logger = await import("@/lib/logger").then((m) => m.default);

  logger.info({ msg: "Starting deploy prep (async)", taskId, payload });
  await logTaskEvent(taskId, "task_progress", "Starting deploy prep: checking DB health");

  if (isPlanLimitBreakerOpen()) {
    throw new Error("Plan-limit circuit breaker is open (recent DB query timeouts/hold) — try again in a few minutes");
  }

  await logTaskEvent(taskId, "task_progress", "Flushing write-behind logs to Prisma");
  const flushed = await runDeployPrepStep(
    "flushWriteBehind",
    DEPLOY_PREP_STEP_TIMEOUT_MS.flushWriteBehind,
    () => flushWriteBehind(),
  );

  await logTaskEvent(taskId, "task_progress", "Ensuring SQLite backup exists");
  const sqlite = await runDeployPrepStep(
    "ensureSqliteBackup",
    DEPLOY_PREP_STEP_TIMEOUT_MS.ensureSqliteBackup,
    () => ensureSqliteBackup(),
  );
  if (!sqlite) {
    throw new Error("SQLite backup not initialized (logs flushed, mirror sync skipped)");
  }

  await logTaskEvent(taskId, "task_progress", "Refreshing SQLite mirror from Prisma");
  await runDeployPrepStep(
    "syncFromPrisma",
    DEPLOY_PREP_STEP_TIMEOUT_MS.syncFromPrisma,
    () => sqlite.syncFromPrisma({ force: true, reason: "admin" }),
  );

  sqlite.persistOpsCounter();
  sqlite.persistDbErrorCounts();
  const health = sqlite.getHealthStatus();
  const rowsFlushed = Object.values(flushed.flushed).reduce((a, b) => a + b, 0);

  await logTaskEvent(taskId, "task_progress", `Deploy prep complete: ${rowsFlushed} rows flushed`);

  return {
    flushed: flushed.flushed,
    retained: flushed.retained,
    pending: flushed.pending,
    rowsFlushed,
    sqlite: health.sqlite,
  };
}

/** A `custom` re-scan is addressed by config id; refuse to guess one. */
function readRescanConfigId(payload?: Record<string, unknown>): string {
  const configId = payload?.configId;
  if (typeof configId !== "string" || configId.length === 0) {
    throw new Error("google_sheets_rescan: configId is required for a custom re-scan");
  }
  return configId;
}

/**
 * Alert Check - Batch checks all alert types against current prices
 */
async function executeAlertCheck(payload?: Record<string, unknown>): Promise<unknown> {
  const batchSize = (payload?.batchSize as number) || 100;
  logger.info({ msg: "Starting alert check", batchSize });

  // 1. Process UserAlerts (User-defined specific targets)
  const userAlerts = await db8.orm.public.UserAlert
    .where({ status: "active" })
    .limit(batchSize)
    .all();

  // 2. Process basic Alerts (System/automatic alerts)
  const systemAlerts = await db8.orm.public.Alert
    .where({ triggered: false })
    .where((a) => a.symbol.isNotNull())
    .limit(batchSize)
    .all();

  if (userAlerts.length === 0 && systemAlerts.length === 0) {
    return { checked: 0, triggered: 0, message: "No active alerts in this batch" };
  }

  // Get unique symbols from both sets
  const symbols = [...new Set([
    ...userAlerts.map(a => a.symbol),
    ...systemAlerts.map(a => a.symbol)
  ].filter(Boolean) as string[])];

  // Get current prices
  const snapshots = await db8.orm.public.StockSnapshot
    .where((s) => s.symbol.in(symbols))
    .orderBy([(s) => s.symbol.asc(), (s) => s.capturedAt.desc()])
    .distinctOn("symbol")
    .all();

  const priceMap = new Map(snapshots.map(s => [
    s.symbol,
    {
      price: Number(s.lastPrice) || 0,
      change: Number(s.change) || 0,
      volume: s.volume ? Number(s.volume) : 0
    }
  ]));

  let triggeredCount = 0;

  // Process UserAlerts
  for (const alert of userAlerts) {
    if (!alert.symbol || !priceMap.has(alert.symbol)) continue;
    const { price } = priceMap.get(alert.symbol)!;
    const target = Number(alert.targetPrice) || 0;

    let triggered = false;
    if (alert.alertType === "price_above") triggered = price > target;
    else if (alert.alertType === "price_below") triggered = price < target;

    if (triggered) {
      const now = new Date();
      await db8.orm.public.UserAlert.where({ id: alert.id }).update({
        status: "triggered",
        triggeredAt: now,
        currentPrice: String(price),
      });

      // Create notification
      await db8.orm.public.Notification.create({
        userId: alert.userId,
        type: "alert_triggered",
        title: `Alert Triggered: ${alert.symbol}`,
        message: `${alert.symbol} hit your target of ${target}. Current price: ${price}`,
        link: `/company/${alert.symbol}`,
      });

      triggeredCount++;
    }
  }

  // Process System Alerts
  const { triggerAlert } = await import("@/lib/services/alertService");
  for (const alert of systemAlerts) {
    if (!alert.symbol || !priceMap.has(alert.symbol)) continue;
    const { price, change } = priceMap.get(alert.symbol)!;
    const condition = alert.condition as any;
    const prevPrice = price - change;
    const pChange = prevPrice > 0 ? (change / prevPrice) * 100 : 0;

    let triggered = false;
    if (alert.type === "price_above" && condition.threshold) triggered = price > condition.threshold;
    else if (alert.type === "price_below" && condition.threshold) triggered = price < condition.threshold;
    else if (alert.type === "price_jump" && condition.changePercent) triggered = Math.abs(pChange) > condition.changePercent;

    if (triggered) {
      await triggerAlert(alert.id);
      triggeredCount++;
    }
  }

  logger.info({
    msg: "Alert check completed",
    userAlertsChecked: userAlerts.length,
    systemAlertsChecked: systemAlerts.length,
    totalTriggered: triggeredCount
  });

  return {
    userAlertsChecked: userAlerts.length,
    systemAlertsChecked: systemAlerts.length,
    triggered: triggeredCount
  };
}

/**
 * Screener - Runs stock screener filters
 */
async function executeScreener(payload?: Record<string, unknown>): Promise<unknown> {
  const configId = payload?.configId as string;
  const filters = payload?.filters as Record<string, unknown>;

  logger.info({ msg: "Starting screener", configId, filters });

  // Get stocks from latest snapshot
  const snapshots = await db8.orm.public.StockSnapshot
    .where((s) => s.capturedAt.gte(new Date(Date.now() - 24 * 60 * 60 * 1000))) // Last 24 hours
    .orderBy((s) => s.lastPrice.desc())
    .limit(500)
    .all();

  // Apply filters (simplified)
  let filtered = snapshots;

  if (filters) {
    if (filters.minPrice) {
      filtered = filtered.filter((s) => (Number(s.lastPrice) || 0) >= (filters.minPrice as number));
    }
    if (filters.maxPrice) {
      filtered = filtered.filter((s) => (Number(s.lastPrice) || 0) <= (filters.maxPrice as number));
    }
    if (filters.minVolume) {
      filtered = filtered.filter((s) => (s.volume || 0) >= (filters.minVolume as number));
    }
    if (filters.sector) {
      filtered = filtered.filter((s) => s.sector === filters.sector);
    }
  }

  // Save results
  if (configId) {
    // Delete old results
    await db8.orm.public.ScreenerResult.where({ configId }).deleteAndCount();

    // Insert new results
    await db8.orm.public.ScreenerResult.createAll(filtered.map((s) => ({
      configId,
      symbol: s.symbol,
      companyName: s.companyName || s.symbol,
      lastPrice: s.lastPrice,
      change: s.change,
      pChange: s.pChange,
      volume: s.volume,
      marketCap: s.marketCap,
      peRatio: s.pe,
      pbRatio: s.pb,
      dividendYield: s.dividendYield,
      sector: s.sector,
      industry: s.industry,
    })));

    // Update config
    await db8.orm.public.ScreenerConfig.where({ id: configId }).update({
      lastRun: new Date(),
      lastResultCount: filtered.length,
    });
  }

  logger.info({ msg: "Screener completed", total: snapshots.length, filtered: filtered.length });

  return { total: snapshots.length, filtered: filtered.length };
}

/**
 * Recommendations - Generate daily stock recommendations via Chartink screeners + AI analysis
 */
async function executeRecommendations(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  logger.info({ msg: "Starting daily recommendations generation", taskId, payloadPhase: payload?.phase });

  try {
    const { runDailyRecommendations } = await import("@/lib/services/dailyRecommendationService");
    // System cron → "system"; admin manual trigger → "admin" (spawnRegularTask sets payload.source)
    const triggeredBy = payload?.source === "admin_manual" ? "admin" : "system";
    // Spec 30 catch-up is a silent RETRY (payload.source === "catchup"): the
    // scheduled run already sent the "AI unavailable" heartbeat, so re-notifying
    // here is what spammed Telegram on 2026-10-14/15.
    const notifyAiUnavailable = payload?.source !== "catchup";
    // Checkpoint phase (Spec 42): when payload.phase is set, run only that
    // bounded phase; otherwise the full monolithic pipeline runs (backward
    // compatible for local/persistent-Node and admin manual runs).
    const phase = payload?.phase as "coordinator" | "batch" | "finalizer" | undefined;
    const result = await runDailyRecommendations({
      triggeredBy,
      notifyAiUnavailable,
      phase,
      taskId,
      runId: payload?.runId as string | undefined,
      batchIndex: payload?.batchIndex as number | undefined,
      stockSlice: Array.isArray(payload?.stockSlice) ? payload.stockSlice : undefined,
      parentTaskId: payload?.parentTaskId as string | undefined,
    });
    const runOutcome =
      result.aiProcessed > 0 ? "completed" :
      result.aiFailed > 0 ? "ai_unavailable" : "empty";
    await logTaskEvent(taskId, "task_progress", "Daily recommendations pipeline finished", {
      runId: result.runId,
      runOutcome,
      phase,
      totalStocks: result.totalStocks,
      aiProcessed: result.aiProcessed,
      aiFailed: result.aiFailed,
      successfulScreeners: result.successfulScreeners,
      executionTimeMs: result.executionTimeMs,
      triggeredBy,
    });
    logger.info({
      msg: "Daily recommendations completed",
      stockCount: result.totalStocks,
      runId: result.runId,
      triggeredBy,
      phase,
      runOutcome,
      aiProcessed: result.aiProcessed,
      aiFailed: result.aiFailed,
    });
    return result;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error({ msg: "Daily recommendations failed", error: errMsg, taskId, phase: payload?.phase });
    throw error;
  }
}

/**
 * Recommendation Performance - Track active recommendations against targets/stop-losses
 */
/**
 * Publish one KPI snapshot after a performance run. This is intentionally
 * best-effort: tracking results remain authoritative if Sheets is unavailable.
 */
async function publishPerformanceMetricsSnapshot(taskId?: string, source = "performance_run"): Promise<void> {
  try {
    const [{ getMetrics }, { exportMetricsSnapshot }] = await Promise.all([
      import("@/lib/services/googleSheets/metricsService"),
      import("@/lib/services/googleSheets/exporter"),
    ]);
    const metrics = await getMetrics();
    if (!metrics.ok) {
      logger.warn({ msg: "Google Sheets performance snapshot skipped", source, reason: metrics.reason });
      if (taskId) await logTaskEvent(taskId, "task_progress", "Google Sheets KPI snapshot skipped", { reason: metrics.reason });
      return;
    }
    const outcome = await exportMetricsSnapshot(metrics.snapshot);
    logger.info({ msg: "Google Sheets performance KPI snapshot finished", source, outcome });
    if (taskId) {
      await logTaskEvent(taskId, "task_progress", "Google Sheets KPI snapshot publish finished", {
        outcome,
        snapshotAt: metrics.snapshot.snapshotAt,
        totalTracked: metrics.snapshot.totalTracked,
      });
    }
  } catch (error) {
    logger.warn({
      msg: "Google Sheets performance KPI snapshot failed (non-fatal)",
      source,
      errorType: error instanceof Error ? error.name : "unknown",
    });
    if (taskId) {
      await logTaskEvent(taskId, "task_progress", "Google Sheets KPI snapshot failed (non-fatal)", {
        errorType: error instanceof Error ? error.name : "unknown",
      }).catch(() => undefined);
    }
  }
}

async function executeRecommendationPerformance(payload?: Record<string, unknown>, taskId?: string): Promise<unknown> {
  logger.info({ msg: "Starting recommendation performance tracking" });

  try {
    const { checkRecommendationPerformance } = await import("@/lib/services/dailyRecommendationService");
    const result = await checkRecommendationPerformance();
    logger.info({ msg: "Performance tracking completed", checked: result.checked, success: true });
    if (taskId) {
      await logTaskEvent(taskId, "task_progress", "Recommendation performance check completed", {
        checked: result.checked,
        updated: result.updated ?? 0,
        skippedNoPrice: result.skippedNoPrice ?? 0,
        targetAchieved: result.targetAchieved,
        stopLossHit: result.stopLossHit,
        success: true,
      });
    }
    // v3.14.0: swing signal performance rides the same 15:30 IST check but is
    // NON-FATAL — a swing check failure must never fail (or retry) the daily
    // recommendations performance task.
    try {
      const { checkSwingPerformance } = await import("@/lib/services/swingPerformanceService");
      if (taskId) {
        await logTaskEvent(taskId, "task_progress", "Swing performance companion started");
      }
      const swing = await checkSwingPerformance();
      if (taskId) {
        await logTaskEvent(taskId, "task_progress", "Swing performance companion completed", {
          checked: swing.checked,
          targetAchieved: swing.targetAchieved,
          stopLossHit: swing.stopLossHit,
          expired: swing.expired,
        });
      }
      logger.info({
        msg: "Swing performance tracking completed",
        checked: swing.checked,
        targetAchieved: swing.targetAchieved,
        stopLossHit: swing.stopLossHit,
        expired: swing.expired,
      });
    } catch (swingError) {
      const swingErrMsg = swingError instanceof Error ? swingError.message : String(swingError);
      if (taskId) {
        await logTaskEvent(taskId, "task_progress", "Swing performance companion failed (non-fatal)", {
          errorType: swingError instanceof Error ? swingError.name : "unknown",
        });
      }
      logger.error({ msg: "Swing performance tracking failed (non-fatal)", error: swingErrMsg });
    }
    // One snapshot per combined recommendation + Swing performance cycle.
    await publishPerformanceMetricsSnapshot(taskId, "recommendation_performance");
    return result;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error({ msg: "Performance tracking failed", error: errMsg });
    throw error;
  }
}

/**
 * Swing Performance - Evaluate posted SwingSignal rows against their AI
 * targets/stops (or expiry after SWING_EXPIRY_DAYS). Invoked standalone via
 * the swing_performance worker task (admin button) — the 15:30 IST daily
 * check runs it inline as a non-fatal companion to the daily performance.
 */
export async function executeSwingPerformance(payload?: Record<string, unknown>): Promise<unknown> {
  logger.info({ msg: "Starting swing performance tracking" });

  try {
    const { checkSwingPerformance } = await import("@/lib/services/swingPerformanceService");
    const result = await checkSwingPerformance();
    await publishPerformanceMetricsSnapshot(undefined, "swing_performance");
    logger.info({
      msg: "Swing performance tracking completed",
      checked: result.checked,
      targetAchieved: result.targetAchieved,
      stopLossHit: result.stopLossHit,
      expired: result.expired,
      updated: result.updated,
      success: true,
    });
    return result;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error({ msg: "Swing performance tracking failed", error: errMsg });
    throw error;
  }
}

/**
 * AI Connection Test - Probe the configured AI model (+ fallback routes)
 * so a dead/misconfigured model is caught BEFORE the daily recommendations
 * run (a failed model historically produced all-HOLD runs).
 */
export async function executeAiConnectionTest(payload?: Record<string, unknown>): Promise<unknown> {
  logger.info({ msg: "Starting AI connection test" });

  try {
    const { runAiConnectionTest } = await import("@/lib/services/ai/connectionTestService");
    const report = await runAiConnectionTest();
    logger.info({
      msg: "AI connection test completed",
      status: report.status,
      configuredModel: report.configuredModel,
      recommendedModel: report.recommendedModel,
    });
    return report;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error({ msg: "AI connection test failed", error: errMsg });
    throw error;
  }
}

/**
 * Market Data Sync - Syncs full market data including quotes
 */
async function executeMarketDataSync(payload?: Record<string, unknown>): Promise<unknown> {
  const indexName = (payload?.indexName as string) || "NIFTY 50";

  logger.info({ msg: "Starting market data sync", indexName });

  const stocks = await getIndexStocks(indexName);

  // Guard against a non-array return (NSE error → getIndexStocks returns
  // null/[]). Without this, `for (const stock of stocks)` throws a bare
  // "X is not iterable" which surfaced in prod as the Daily Market Sync
  // (system) `market_data` task failing with "a is not iterable". Throw a
  // clear, actionable error including the index name for diagnostics (v3.26.0).
  if (!Array.isArray(stocks) || stocks.length === 0) {
    throw new Error(
      `No stocks fetched from NSE for index "${indexName}" (market data sync). ` +
        "Verify NSE endpoint availability and index name."
    );
  }

  const now = new Date();
  let synced = 0;

  for (const stock of stocks) {
    try {
      const existing = await db8.orm.public.StockSnapshot.first({
        symbol: stock.symbol,
        capturedAt: now,
      });
      if (existing) {
        await db8.orm.public.StockSnapshot.where({ id: existing.id }).update({
          lastPrice: stock.lastPrice ? String(parseFloat(stock.lastPrice)) : null,
          change: stock.change ? String(parseFloat(stock.change)) : null,
          pChange: stock.pChange ? String(parseFloat(stock.pChange)) : null,
          volume: stock.totalTradedVolume ? BigInt(stock.totalTradedVolume) : null,
        });
      } else {
        await db8.orm.public.StockSnapshot.create({
          symbol: stock.symbol,
          companyName: stock.meta?.companyName || stock.symbol,
          lastPrice: stock.lastPrice ? String(parseFloat(stock.lastPrice)) : null,
          change: stock.change ? String(parseFloat(stock.change)) : null,
          pChange: stock.pChange ? String(parseFloat(stock.pChange)) : null,
          open: stock.open ? String(parseFloat(stock.open)) : null,
          high: stock.dayHigh ? String(parseFloat(stock.dayHigh)) : null,
          low: stock.dayLow ? String(parseFloat(stock.dayLow)) : null,
          previousClose: stock.previousClose ? String(parseFloat(stock.previousClose)) : null,
          volume: stock.totalTradedVolume ? BigInt(stock.totalTradedVolume) : null,
          yearHigh: stock.yearHigh ? String(parseFloat(stock.yearHigh)) : null,
          yearLow: stock.yearLow ? String(parseFloat(stock.yearLow)) : null,
          capturedAt: now,
        });
      }
      synced++;
    } catch (error) {
      logger.warn({ msg: "Failed to sync stock", symbol: stock.symbol, error });
    }
  }

  logger.info({ msg: "Market data sync completed", indexName, synced });

  // v3.14.1: Step 5 — pre-warm IPO AI analysis for all Active IPOs so the
  // analysis is ready before any user clicks "AI Analysis". Non-fatal:
  // IPO pre-warm failure must not block the stock sync.
  try {
    const ipoResult = await executeIpoAnalysisPrewarm(payload);

    // Step 6 — clean stale IPO analysis rows (90-day TTL). Non-fatal.
    let cleanupResult: { deleted: number } | undefined;
    try {
      cleanupResult = (await executeIpoAnalysisCleanup(payload)) as { deleted: number };
    } catch (cleanupErr) {
      logger.warn({
        msg: "IPO analysis cleanup failed (non-fatal)",
        error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
      });
    }

    return { indexName, total: stocks.length, synced, ipoPrewarm: ipoResult, ipoCleanup: cleanupResult };
  } catch (ipoErr) {
    logger.warn({
      msg: "IPO analysis pre-warm failed (non-fatal, stock sync still succeeds)",
      error: ipoErr instanceof Error ? ipoErr.message : String(ipoErr),
    });
    return { indexName, total: stocks.length, synced };
  }
}

/**
 * v3.14.1: IPO Analysis Pre-warm — generates AI analysis for all Active
 * (Open Now) IPOs so the analysis is ready before any user clicks "AI
 * Analysis". Uses the cache-aware `getIpoAnalysis` — if analysis already
 * exists (cache hit), no AI call is made. Per-IPO error tolerance.
 *
 * Called at the end of `executeMarketDataSync` (non-fatal) and also
 * available as a standalone `ipo_analysis_prewarm` worker task.
 */
export async function executeIpoAnalysisPrewarm(_payload?: Record<string, unknown>): Promise<unknown> {
  const { getUpcomingIpoIssues } = await import("@/lib/services/nseIpoService");
  const { getIpoAnalysis } = await import("@/lib/services/ipoAnalysisService");

  logger.info({ msg: "Starting IPO analysis pre-warm" });

  const { data: issues } = await getUpcomingIpoIssues();
  const activeIssues = issues.filter(
    (i) => (i.status || "").toLowerCase() === "active"
  );

  if (activeIssues.length === 0) {
    logger.info({ msg: "IPO analysis pre-warm: no Active IPOs found" });
    return { total: 0, generated: 0, cached: 0, errors: 0 };
  }

  let generated = 0;
  let cached = 0;
  let errors = 0;

  for (const issue of activeIssues) {
    try {
      const result = await getIpoAnalysis(issue.symbol);
      if (result.source === "ai") {
        generated++;
      } else {
        cached++;
      }
      logger.info({
        msg: "IPO analysis pre-warm: processed",
        symbol: issue.symbol,
        source: result.source,
      });
    } catch (err) {
      errors++;
      logger.warn({
        msg: "IPO analysis pre-warm: failed for symbol (non-fatal)",
        symbol: issue.symbol,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const summary = { total: activeIssues.length, generated, cached, errors };
  logger.info({ msg: "IPO analysis pre-warm completed", ...summary });

  return summary;
}

/**
 * IPO Analysis TTL Cleanup — deletes stale IPO analysis rows from
 * MarketCache (retention: 90 days).  Non-fatal: DB errors are logged
 * and returned as `{ deleted: 0, error: "..." }`.
 *
 * Called at the end of `executeMarketDataSync` (non-fatal) and also
 * available as a standalone `ipo_analysis_cleanup` worker task.
 */
export async function executeIpoAnalysisCleanup(_payload?: Record<string, unknown>): Promise<unknown> {
  const { cleanStaleIpoAnalysisRows } = await import("@/lib/services/ipoAnalysisService");

  logger.info({ msg: "Starting IPO analysis TTL cleanup" });

  const deleted = await cleanStaleIpoAnalysisRows();

  const summary = { deleted };
  logger.info({ msg: "IPO analysis TTL cleanup completed", ...summary });

  return summary;
}

/**
 * Events Sync - Fetches market events from NSE
 */
async function executeEventsSync(payload?: Record<string, unknown>): Promise<unknown> {
  const { getEventCalendar } = await import("@/lib/index-service");
  logger.info({ msg: "Starting events sync" });

  const events = await getEventCalendar();
  // Implementation of storing events would go here
  return { total: events.length, message: "Events fetched and processed" };
}

/**
 * News Sync - Fetches market news
 */
async function executeNewsSync(payload?: Record<string, unknown>): Promise<unknown> {
  logger.info({ msg: "Starting news sync" });
  // Mocking news fetch for now
  return { message: "News fetching not fully implemented yet" };
}

/**
 * Announcements Sync - Fetches corporate announcements from NSE
 */
async function executeAnnouncementsSync(payload?: Record<string, unknown>): Promise<unknown> {
  const { getCorporateAnnouncements } = await import("@/lib/index-service");
  logger.info({ msg: "Starting announcements sync" });

  const announcements = await getCorporateAnnouncements();
  return { total: announcements.length, message: "Announcements processed" };
}

/**
 * CSV Processing — processes an uploaded CSV file and inserts into daily_prices
 */
async function executeCsvProcessing(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  const filePath = payload?.filePath as string;
  const fileName = payload?.fileName as string;

  logger.info({ msg: "Starting CSV processing", taskId, filePath, fileName });

  if (!filePath) {
    throw new Error("No filePath provided in task payload");
  }

  // Dynamic import to avoid circular dependencies
  const { runIngestion } = await import("@/lib/services/ingestService");
  const result = await runIngestion(filePath);

  if (result.status === "error") {
    throw new Error(result.error || "CSV ingestion failed");
  }

  await logTaskEvent(taskId, "csv_row_processed", `Processed ${result.rows} rows from ${fileName || filePath}`, {
    rows: result.rows,
    fileName,
  });

  logger.info({ msg: "CSV processing completed", taskId, rows: result.rows });

  return { rows: result.rows, fileName, status: result.status };
}

/**
 * Password Reset — handles password reset task tracking
 * The actual reset is handled by auth routes; this tracks the admin action.
 */
async function executePasswordReset(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  const userId = payload?.userId as number;
  const userEmail = payload?.userEmail as string;

  logger.info({ msg: "Processing password reset task", taskId, userId, userEmail });

  if (!userId && !userEmail) {
    throw new Error("userId or userEmail required for password reset");
  }

  // Find the user
  const where = userId ? { id: userId } : { email: userEmail };
  const user = await db8.orm.public.User.where(where).first();

  if (!user) {
    throw new Error(`User not found: ${userId || userEmail}`);
  }

  // Increment token version to invalidate all existing sessions
  await db8.transaction(async (tx) => {
    const current = await tx.orm.public.User.where({ id: user.id }).forUpdate().first();
    if (!current) return;
    await tx.orm.public.User.where({ id: user.id }).update({
      tokenVersion: current.tokenVersion + 1,
    });
  });

  return { userId: user.id, email: user.email, message: "Token version incremented, all sessions invalidated" };
}

/**
 * Notification Broadcast — sends notifications to target users
 */
async function executeNotificationBroadcast(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  const title = payload?.title as string;
  const message = payload?.message as string;
  const type = (payload?.type as string) || "system";
  const target = (payload?.target as string) || "all"; // "all" | specific userId
  const link = payload?.link as string | undefined;

  logger.info({ msg: "Broadcasting notification", taskId, title, target });

  if (!title || !message) {
    throw new Error("title and message are required for notification broadcast");
  }

  let targetUserIds: number[] = [];

  if (target === "all") {
    const users = await db8.orm.public.User.select("id").all();
    targetUserIds = users.map((u) => u.id);
  } else {
    targetUserIds = [parseInt(target)];
  }

  let sent = 0;
  for (const uid of targetUserIds) {
    try {
      await db8.orm.public.Notification.create({
        userId: uid,
        type,
        title,
        message,
        link: link ?? null,
      });
      sent++;
    } catch (error) {
      logger.warn({ msg: "Failed to create notification for user", userId: uid, error });
    }
  }

  await logTaskEvent(taskId, "notification_sent", `Sent ${sent}/${targetUserIds.length} notifications`, {
    title,
    sent,
    total: targetUserIds.length,
  });

  return { sent, total: targetUserIds.length, title };
}

/**
 * Announcement Management — creates or updates admin announcements
 */
async function executeAnnouncementMgmt(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  const action = (payload?.action as string) || "create";
  const title = payload?.title as string;
  const message = payload?.message as string;
  const type = (payload?.type as string) || "info";
  const announcementTarget = (payload?.target as string) || "all";
  const createdBy = (payload?.createdBy as number) || 1;

  logger.info({ msg: "Managing announcement", taskId, action, title });

  if (action === "create") {
    if (!title || !message) {
      throw new Error("title and message are required for creating an announcement");
    }

    const announcement = await db8.orm.public.AdminAnnouncement.create({
      title,
      message,
      type,
      target: announcementTarget,
      createdBy,
    });

    return { action: "created", id: announcement.id, title };
  }

  if (action === "deactivate") {
    const id = payload?.id as number;
    if (!id) throw new Error("id required for deactivating announcement");

    await db8.orm.public.AdminAnnouncement.where({ id }).update({ isActive: false });

    return { action: "deactivated", id };
  }

  throw new Error(`Unknown announcement action: ${action}`);
}

/**
 * Maintenance / Cleanup — cleans old data from various tables
 */
async function executeMaintenance(taskId: string, payload?: Record<string, unknown>): Promise<unknown> {
  const daysToKeep = (payload?.daysToKeep as number) || 30;
  const cutoff = new Date(Date.now() - daysToKeep * 24 * 60 * 60 * 1000);

  logger.info({ msg: "Starting maintenance cleanup", taskId, daysToKeep, cutoff: cutoff.toISOString() });

  // Clean old completed/failed tasks
  const tasksDeleted = await db8.orm.public.WorkerTask
    .where((r) => r.status.in(["completed", "failed", "cancelled"]))
    .where((r) => r.completedAt.lt(cutoff))
    .deleteAndCount();

  // Clean old task events
  const eventsDeleted = await db8.orm.public.TaskEvent
    .where((r) => r.createdAt.lt(cutoff))
    .deleteAndCount();

  // Clean old API request logs
  const logsDeleted = await db8.orm.public.APIRequestLog
    .where((r) => r.createdAt.lt(cutoff))
    .deleteAndCount();

  const result = { tasksDeleted, eventsDeleted, logsDeleted, cutoffDate: cutoff.toISOString() };
  logger.info({ msg: "Maintenance cleanup completed", taskId, ...result });

  return result;
}

/**
 * F-Score Calculation - Calculate Piotroski F-Score for all stocks
 * F-Score = Profitability + Leverage + Liquidity + Dilution + Efficiency
 */
async function executeFScoreCalculation(payload?: Record<string, unknown>): Promise<unknown> {
  const batchSize = (payload?.batchSize as number) || 100;
  
  logger.info({ msg: "Starting F-Score calculation", batchSize });

  // Get all symbols from database
  const symbols = await db8.orm.public.Symbol
    .select("symbol")
    .limit(batchSize)
    .offset(payload?.offset as number || 0)
    .all();

  let calculated = 0;
  let errors = 0;

  for (const { symbol } of symbols) {
    try {
      // Get fundamentals for this symbol
      const fundamentals = await db8.orm.public.Fundamental
        .where({ ticker: symbol })
        .orderBy((r) => r.asOf.desc())
        .limit(2)
        .all();

      if (fundamentals.length < 1) {
        continue;
      }

      const current = fundamentals[0];
      const previous = fundamentals[1];

      // Calculate F-Score
      const fScore = calculateFScore(current, previous);
      
      // Save to database
      const scoreFields = {
        fScore: fScore.total,
        roa: decimalOrNull(fScore.roa),
        roaChange: decimalOrNull(fScore.roaChange),
        cfo: decimalOrNull(fScore.cfo),
        cfoVsNi: decimalOrNull(fScore.cfoVsNi),
        leverage: decimalOrNull(fScore.leverage),
        leverageChange: decimalOrNull(fScore.leverageChange),
        currentRatio: decimalOrNull(fScore.currentRatio),
        currentRatioChg: decimalOrNull(fScore.currentRatioChg),
        sharesChange: decimalOrNull(fScore.sharesChange),
        grossMargin: decimalOrNull(fScore.grossMargin),
        marginChange: decimalOrNull(fScore.marginChange),
        assetTurnover: decimalOrNull(fScore.assetTurnover),
        turnoverChange: decimalOrNull(fScore.turnoverChange),
      };
      const existingScore = await db8.orm.public.FinancialScore.first({
        symbol,
        periodType: current.periodType,
        asOf: current.asOf,
      });
      if (existingScore) {
        await db8.orm.public.FinancialScore.where({ id: existingScore.id }).update(scoreFields);
      } else {
        await db8.orm.public.FinancialScore.create({
          symbol,
          periodType: current.periodType,
          asOf: current.asOf,
          ...scoreFields,
        });
      }

      calculated++;
    } catch (error) {
      errors++;
      logger.warn({ msg: "F-Score calculation error", symbol, error });
    }
  }

  const result = { calculated, errors, batchSize };
  logger.info({ msg: "F-Score calculation completed", ...result });

  return result;
}

/**
 * F-Score Batch - Calculate F-Score for a batch of specific symbols
 */
async function executeFScoreBatch(payload?: Record<string, unknown>): Promise<unknown> {
  const symbolList = payload?.symbols as string[];
  
  if (!symbolList || !Array.isArray(symbolList)) {
    throw new Error("symbols array required for fscore_batch");
  }

  logger.info({ msg: "Starting F-Score batch calculation", symbols: symbolList.length });

  let calculated = 0;
  let skipped = 0;

  for (const symbol of symbolList) {
    try {
      const fundamentals = await db8.orm.public.Fundamental
        .where({ ticker: symbol })
        .orderBy((r) => r.asOf.desc())
        .limit(2)
        .all();

      if (fundamentals.length < 1) {
        skipped++;
        continue;
      }

      const current = fundamentals[0];
      const previous = fundamentals[1];
      const fScore = calculateFScore(current, previous);

      const batchFields = {
        fScore: fScore.total,
        roa: decimalOrNull(fScore.roa),
        cfo: decimalOrNull(fScore.cfo),
        leverage: decimalOrNull(fScore.leverage),
        grossMargin: decimalOrNull(fScore.grossMargin),
        assetTurnover: decimalOrNull(fScore.assetTurnover),
      };
      const existingBatchScore = await db8.orm.public.FinancialScore.first({
        symbol,
        periodType: current.periodType,
        asOf: current.asOf,
      });
      if (existingBatchScore) {
        await db8.orm.public.FinancialScore.where({ id: existingBatchScore.id }).update({ fScore: fScore.total });
      } else {
        await db8.orm.public.FinancialScore.create({
          symbol,
          periodType: current.periodType,
          asOf: current.asOf,
          ...batchFields,
        });
      }

      calculated++;
    } catch (error) {
      logger.warn({ msg: "F-Score batch error", symbol, error });
    }
  }

  return { calculated, skipped, total: symbolList.length };
}

/**
 * F-Score Single - Calculate F-Score for a single symbol
 */
async function executeFScoreSingle(payload?: Record<string, unknown>): Promise<unknown> {
  const symbol = payload?.symbol as string;
  
  if (!symbol) {
    throw new Error("symbol required for fscore_single");
  }

  logger.info({ msg: "Calculating F-Score for single symbol", symbol });

  const fundamentals = await db8.orm.public.Fundamental
    .where({ ticker: symbol })
    .orderBy((r) => r.asOf.desc())
    .limit(2)
    .all();

  if (fundamentals.length < 1) {
    throw new Error(`No fundamentals data found for ${symbol}`);
  }

  const current = fundamentals[0];
  const previous = fundamentals[1];
  const fScore = calculateFScore(current, previous);

  const singleFields = {
    fScore: fScore.total,
    roa: decimalOrNull(fScore.roa),
    cfo: decimalOrNull(fScore.cfo),
    leverage: decimalOrNull(fScore.leverage),
    grossMargin: decimalOrNull(fScore.grossMargin),
    assetTurnover: decimalOrNull(fScore.assetTurnover),
  };
  const existingSingleScore = await db8.orm.public.FinancialScore.first({
    symbol,
    periodType: current.periodType,
    asOf: current.asOf,
  });
  if (existingSingleScore) {
    await db8.orm.public.FinancialScore.where({ id: existingSingleScore.id }).update({ fScore: fScore.total });
  } else {
    await db8.orm.public.FinancialScore.create({
      symbol,
      periodType: current.periodType,
      asOf: current.asOf,
      ...singleFields,
    });
  }

  logger.info({ msg: "F-Score calculated", symbol, fScore: fScore.total });

  return {
    symbol,
    fScore: fScore.total,
    ...fScore,
  };
}

/** Prisma 8 returns Decimal columns as strings; convert nullable numbers. */
function decimalOrNull(value: number | null | undefined): string | null {
  return value == null ? null : String(value);
}

/**
 * Calculate Piotroski F-Score
 */
function calculateFScore(current: any, previous: any) {
  // Calculate ROA (Return on Assets)
  const currentRoa = Number(current.netIncome) / Number(current.totalAssets);
  const previousRoa = previous ? Number(previous.netIncome) / Number(previous.totalAssets) : 0;
  
  // Calculate CFO (using net income as proxy)
  const currentCfo = Number(current.netIncome);
  const previousCfo = previous ? Number(previous.netIncome) : 0;
  
  // Calculate Leverage
  const currentLeverage = Number(current.totalLiabilities) / Number(current.totalAssets);
  const previousLeverage = previous ? Number(previous.totalLiabilities) / Number(previous.totalAssets) : 0;
  
  // Calculate Current Ratio
  const currentRatio = Number(current.totalAssets) / Number(current.totalLiabilities);
  const previousRatio = previous ? Number(previous.totalAssets) / Number(previous.totalLiabilities) : 0;
  
  // Calculate Gross Margin
  const currentMargin = Number(current.revenue) > 0 ? Number(current.netIncome) / Number(current.revenue) : 0;
  const previousMargin = previous && Number(previous.revenue) > 0 ? Number(previous.netIncome) / Number(previous.revenue) : 0;
  
  // Calculate Asset Turnover
  const currentTurnover = Number(current.totalAssets) > 0 ? Number(current.revenue) / Number(current.totalAssets) : 0;
  const previousTurnover = previous && Number(previous.totalAssets) > 0 ? Number(previous.revenue) / Number(previous.totalAssets) : 0;

  // Calculate F-Score (9 criteria)
  let fScore = 0;
  
  // Profitability Criteria (4 points)
  if (currentRoa > 0) fScore++; // ROA > 0
  if (currentCfo > 0) fScore++; // CFO > 0
  if (currentRoa > previousRoa) fScore++; // ROA improving
  if (currentCfo > currentRoa) fScore++; // CFO > Net Income
  
  // Leverage Criteria (1 point)
  if (currentLeverage < previousLeverage) fScore++; // Decreasing leverage
  
  // Liquidity Criteria (1 point)
  if (currentRatio > previousRatio) fScore++; // Current ratio improving
  
  // Dilution Criteria (1 point)
  // Simplified - would need share count data
  fScore++; // No dilution (simplified)
  
  // Efficiency Criteria (2 points)
  if (currentMargin > previousMargin) fScore++; // Margin improving
  if (currentTurnover > previousTurnover) fScore++; // Turnover improving

  return {
    total: fScore,
    roa: currentRoa,
    roaChange: currentRoa - previousRoa,
    cfo: currentCfo,
    cfoVsNi: currentCfo - currentRoa,
    leverage: currentLeverage,
    leverageChange: currentLeverage - previousLeverage,
    currentRatio: currentRatio,
    currentRatioChg: currentRatio - previousRatio,
    sharesChange: 0, // Simplified
    grossMargin: currentMargin,
    marginChange: currentMargin - previousMargin,
    assetTurnover: currentTurnover,
    turnoverChange: currentTurnover - previousTurnover,
  };
}
