// lib/services/recommendationCronService.ts
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { calculateNextRun } from "@/lib/cron-parser";
import { getCronFrom } from "@/lib/services/timeCorrection";

/**
 * Self-healing cron jobs for the Daily Recommendations engine (v3.5.0)
 * plus the Daily Market Sync (v3.5.8) and the AI Connection Test (v3.7.1).
 *
 * Ensures the six SYSTEM-managed jobs exist and are active:
 *   - Daily Recommendations          `30 4 * * 1-5`    = 10:00 AM IST (Mon-Fri)
 *   - Recommendation Performance     `30 10 * * 1-5`   = 04:00 PM IST (Mon-Fri)
 *   - Daily Market Sync              `1 1 * * 1-5`     = 06:31 AM IST (Mon-Fri)
 *   - AI Connection Test             step 30 every min (08:30–15:30 IST, Mon-Fri)
 *     (Mon-Fri, every 30 min) — probes the configured AI model + fallback
 *     routes BEFORE the 10:00 AM IST recommendations run so a dead model is
 *     caught early instead of producing an all-HOLD run.
 *   - Historical Price Sync          `45 10 * * 1-5`   = 04:15 PM IST (Mon-Fri)
 *     (Spec 35) — daily EOD NSE backfill into daily_prices so Swing momentum
 *     indicators (momentum20 / volatility20 / distanceFrom20dHigh) have bars.
 *   - Market Scan                    `0 4,7,10 * * 1-5` = 09:30/12:30/15:30 IST
 *     (Spec 55) — snapshots the NSE movers and computes prediction targets;
 *     runMarketScan itself skips non-market days and pre-open ticks.
 *
 * The six jobs are executed by the in-process cron daemon (v3.11.0):
 * lib/services/worker/cron-daemon.ts registers each active CronJob row on
 * the node-cron scheduler (timezone UTC — see `SYSTEM_CRON_TIMEZONE`) and
 * spawns a WorkerTask via spawnDueCronJob → spawnCronTask. The daemon replaced
 * the old Netlify scheduled functions (cron-recommendations /
 * cron-performance / cron-market-sync / cron-ai-connection-test →
 * run-cron-background.ts, deleted in v3.11.0). WorkerTask execution still flows
 * through executeTask, which handles historical_price_sync too (plus
 * `ai_connection_test` for local/admin-triggered runs).
 *
 * Times are UTC: IST = UTC + 5:30. The worker scheduler (worker-engine.ts)
 * picks up due jobs via `nextRun` and spawns tasks through `spawnCronTask`,
 * which marks them `triggeredBy: "cron"`. Admin-triggered runs pass
 * `triggeredBy: "system"` to distinguish system-spawned tasks.
 *
 * Idempotent: safe to call on every worker/scheduler start and from the
 * admin recommendations GET handler (upsert by stable name).
 */
export const RECOMMENDATION_CRON_NAME = "Daily Recommendations (System)";
export const RECOMMENDATION_PERFORMANCE_CRON_NAME = "Recommendation Performance Check (System)";
export const MARKET_SYNC_CRON_NAME = "Daily Market Sync (System)";
export const AI_CONNECTION_TEST_CRON_NAME = "AI Connection Test (System)";
export const HISTORICAL_PRICE_SYNC_CRON_NAME = "Historical Price Sync (System)";
export const MARKET_SCAN_CRON_NAME = "Market Scan (System)";
export const RECOMMENDATION_CRON_EXPR = "30 4 * * 1-5"; // 10:00 AM IST Mon-Fri
export const RECOMMENDATION_PERFORMANCE_CRON_EXPR = "30 10 * * 1-5"; // 04:00 PM IST Mon-Fri
export const MARKET_SYNC_CRON_EXPR = "1 1 * * 1-5"; // 06:31 AM IST Mon-Fri (UTC 01:01)
export const AI_CONNECTION_TEST_CRON_EXPR = "*/30 3-10 * * 1-5"; // 08:30–15:30 IST Mon-Fri
// Spec 35: NSE publishes EOD bars after market close — 16:15 IST is safely
// after the close AND after the 16:00 IST recommendation-performance run.
export const HISTORICAL_PRICE_SYNC_CRON_EXPR = "45 10 * * 1-5"; // 4:15 PM IST Mon-Fri (UTC 10:45)
// Spec 55: 09:30 / 12:30 / 15:30 IST scan slots (UTC 04:00 / 07:00 / 10:00).
export const MARKET_SCAN_CRON_EXPR = "0 4,7,10 * * 1-5";

/**
 * Timezone every SYSTEM cron row is persisted with. MUST equal the daemon's
 * `DEFAULT_TIMEZONE` (UTC) so node-cron registration agrees with
 * `calculateNextRun` (UTC) — the previous `"Asia/Kolkata"` value produced a
 * 5.5h split-brain between when a job fired and when it was due (spec 25).
 */
export const SYSTEM_CRON_TIMEZONE = "UTC";

/**
 * Maps every SYSTEM cron task type to its CronJob name so worker outcome
 * recording (recordSystemRunOutcome) can update successCount / failureCount
 * for all six system jobs, not just the recommendation pair.
 */
export const SYSTEM_JOB_NAME_BY_TASK_TYPE: Record<string, string> = {
  recommendations: RECOMMENDATION_CRON_NAME,
  recommendation_performance: RECOMMENDATION_PERFORMANCE_CRON_NAME,
  market_data: MARKET_SYNC_CRON_NAME,
  ai_connection_test: AI_CONNECTION_TEST_CRON_NAME,
  historical_price_sync: HISTORICAL_PRICE_SYNC_CRON_NAME,
  market_scan: MARKET_SCAN_CRON_NAME,
};

export interface EnsureRecommendationCronsResult {
  ensured: number;
  jobs: Array<{ name: string; taskType: string; cronExpression: string }>;
}

export interface RecordCronRunResult {
  found: boolean;
  lastRun?: Date | null;
  runCount?: number;
  successCount?: number;
  failureCount?: number;
  nextRun?: Date | null;
}

export interface RecordCronRunOptions {
  /**
   * True when the run was spawned via spawnCronTask (cronJobId linked) — that
   * path already increments runCount and advances nextRun at spawn time, so
   * only the outcome counters (and a completion-time lastRun) are written
   * here to avoid double counting. v3.11.0: the in-process cron daemon always
   * spawns via spawnCronTask, so scheduled runs use this.
   */
  skipSpawnCounted?: boolean;
}

/**
 * Record an execution of a SYSTEM-managed recommendation cron job.
 *
 * WHY THIS EXISTS:
 * Scheduled runs (in-process cron daemon, v3.11.0) execute via
 * spawnDueCronJob → spawnCronTask, which writes the ledger (lastRun /
 * runCount / successCount / failureCount / nextRun) at spawn time — but the
 * success/failure OUTCOME is only known after executeTask finishes. Manual
 * admin runs (spawnRegularTask, no cronJobId) never touch the ledger. So
 * this function is the single writer for run OUTCOMES:
 *   - worker-service.ts executeTask completion paths for system task types
 *     (recommendations / recommendation_performance) — success + failure
 *   - app/api/admin/workers/route.ts PATCH runNow/retry (manual runs for
 *     tasks WITHOUT a cronJobId — cronJobId-linked tasks are already counted
 *     at spawn time by spawnCronTask, so we skip them to avoid double-count)
 *
 * Job is located by stable name (idempotent with ensureRecommendationCrons).
 * Safe no-op (found:false) when the job does not exist — never throws.
 */
export async function recordCronRun(jobName: string, success: boolean, options?: RecordCronRunOptions): Promise<RecordCronRunResult> {
  try {
    const job = await db8.orm.public.CronJob.where({ name: jobName }).first();
    if (!job) {
      logger.warn({ msg: "recordCronRun: cron job not found (no-op)", jobName });
      return { found: false };
    }

    // Atomic increments: lock the row, then write the new counters.
    const updated = await db8.transaction(async (tx) => {
      const current = await tx.orm.public.CronJob.where({ id: job.id }).forUpdate().first();
      if (!current) return null;
      const data: Record<string, unknown> = {
        lastRun: new Date(),
        successCount: current.successCount + (success ? 1 : 0),
        failureCount: current.failureCount + (success ? 0 : 1),
      };
      if (!options?.skipSpawnCounted) {
        data.runCount = current.runCount + 1;
        data.nextRun = calculateNextRun(job.cronExpression, getCronFrom());
      }
      return await tx.orm.public.CronJob.where({ id: job.id }).update(data as never);
    });

    if (!updated) {
      logger.warn({ msg: "recordCronRun: cron job not found (no-op)", jobName });
      return { found: false };
    }

    logger.info({
      msg: "Recorded cron job run",
      jobName,
      success,
      runCount: updated.runCount,
      successCount: updated.successCount,
      failureCount: updated.failureCount,
      nextRun: updated.nextRun,
    });

    return {
      found: true,
      lastRun: updated.lastRun,
      runCount: updated.runCount,
      successCount: updated.successCount,
      failureCount: updated.failureCount,
      nextRun: updated.nextRun,
    };
  } catch (error) {
    logger.error({ msg: "Failed to record cron job run (non-fatal)", jobName, error });
    return { found: false };
  }
}

export async function ensureRecommendationCrons(): Promise<EnsureRecommendationCronsResult> {
  const definitions: Array<{
    name: string;
    description: string;
    taskType: string;
    cronExpression: string;
    /** Extra config keys merged over the standard {systemManaged, timezone} pair. */
    config?: Record<string, unknown>;
  }> = [
    {
      name: RECOMMENDATION_CRON_NAME,
      description: "System-managed daily recommendation generation (10:00 AM IST, Mon-Fri)",
      taskType: "recommendations",
      cronExpression: RECOMMENDATION_CRON_EXPR,
    },
    {
      name: RECOMMENDATION_PERFORMANCE_CRON_NAME,
      description: "System-managed recommendation performance check + archival (04:00 PM IST, Mon-Fri)",
      taskType: "recommendation_performance",
      cronExpression: RECOMMENDATION_PERFORMANCE_CRON_EXPR,
    },
    {
      name: MARKET_SYNC_CRON_NAME,
      description: "System-managed daily NSE market sync — corporate actions + stock list (06:31 AM IST, Mon-Fri)",
      taskType: "market_data",
      cronExpression: MARKET_SYNC_CRON_EXPR,
    },
    {
      name: AI_CONNECTION_TEST_CRON_NAME,
      description: "System-managed AI provider connection test — probes the configured model + fallback routes (every 30 min, 08:30–15:30 IST, Mon-Fri)",
      taskType: "ai_connection_test",
      cronExpression: AI_CONNECTION_TEST_CRON_EXPR,
    },
    {
      // Spec 35: the v3.10.0 sync task existed only as a manual worker type —
      // it was never scheduled, so daily_prices went stale and every Swing
      // momentum indicator rendered as a dash. Scheduled WRITES (dryRun:false):
      // spawnDueCronJob passes job.config → task payload and
      // executeHistoricalPriceSync reads payload.dryRun (manual admin runs
      // without config still default to dry-run there).
      name: HISTORICAL_PRICE_SYNC_CRON_NAME,
      description: "System-managed daily NSE EOD backfill into daily_prices — swing momentum indicators source (4:15 PM IST, Mon-Fri)",
      taskType: "historical_price_sync",
      cronExpression: HISTORICAL_PRICE_SYNC_CRON_EXPR,
      config: { dryRun: false },
    },
    {
      // Spec 55: three scan slots per market day. runMarketScan owns the
      // market-day/market-open guard and per-slot idempotency, so the job
      // needs no extra config; a missed slot is only caught up by the
      // existing 15-minute catch-up rule.
      name: MARKET_SCAN_CRON_NAME,
      description: "System-managed NSE market scan + prediction targets (09:30/12:30/15:30 IST, Mon-Fri)",
      taskType: "market_scan",
      cronExpression: MARKET_SCAN_CRON_EXPR,
    },
  ];

  const jobs: EnsureRecommendationCronsResult["jobs"] = [];
  let ensured = 0;

  for (const def of definitions) {
    try {
      const existing = await db8.orm.public.CronJob.where({ name: def.name }).first();

      // Compute the next future occurrence. Only used when the existing
      // nextRun is null or already in the future — overdue jobs (nextRun in
      // the past) are deliberately left untouched so catchUpMissedCronJobs()
      // can find and spawn them. Advancing nextRun for an overdue job would
      // silently drop it (the job fires once per day, so a missed tick means
      // waiting until the next day).
      const nextRun = calculateNextRun(def.cronExpression, getCronFrom());

      // The persisted config for this def: standard system pair + optional
      // per-def extras (Spec 35: historical_price_sync dryRun:false). Compared
      // against the existing row so drift rewrites, and written on create.
      const defConfig = {
        systemManaged: true,
        timezone: SYSTEM_CRON_TIMEZONE,
        ...(def.config ?? {}),
      } as Record<string, unknown>;

      if (existing) {
        // Self-heal: keep the job active + fix schedule if drifted.
        // ensureRecommendationCrons runs once per start (on boot), never inside
        // the 5s poll loop. Do NOT advance nextRun for overdue jobs — leave
        // them for catchUpMissedCronJobs() to spawn.
        const existingConfig = (existing.config ?? {}) as Record<string, unknown>;
        // Spec 25: a system row persisted with the old `timezone: "Asia/Kolkata"`
        // (or missing the systemManaged flag) must be rewritten, else the daemon
        // keeps registering it 5.5h off its UTC nextRun. Spec 35: per-def extra
        // config keys (e.g. historical_price_sync dryRun:false) are compared too.
        const configDrifted = Object.entries(defConfig).some(
          ([key, value]) =>
            JSON.stringify(existingConfig[key]) !== JSON.stringify(value),
        );
        const changed =
          existing.isActive !== true ||
          existing.taskType !== def.taskType ||
          existing.cronExpression !== def.cronExpression ||
          configDrifted;

        // Only advance nextRun if it's null or already in the future. An
        // overdue nextRun (past) must be preserved so catchUpMissedCronJobs
        // can find and spawn the missed job.
        const existingNextRun = existing.nextRun;
        const nextRunIsOverdue =
          existingNextRun instanceof Date && existingNextRun.getTime() <= Date.now();
        const data: Record<string, unknown> = {};
        if (!nextRunIsOverdue) {
          data.nextRun = nextRun;
        }
        if (changed) {
          data.taskType = def.taskType;
          data.cronExpression = def.cronExpression;
          data.description = def.description;
          data.isActive = true;
          data.config = defConfig as never;
        }

        // Only update if there's something to change
        if (changed || Object.keys(data).length > 0) {
          await db8.orm.public.CronJob.where({ id: existing.id }).update(data as never);
        }
        logger.info({
          msg: changed ? "Self-healed recommendation cron job" : "Recomputed recommendation cron job nextRun",
          name: def.name,
          nextRun,
          changed,
        });
      } else {
        await db8.orm.public.CronJob.create({
          name: def.name,
          description: def.description,
          taskType: def.taskType,
          cronExpression: def.cronExpression,
          isActive: true,
          nextRun,
          config: defConfig as never,
        });
        logger.info({ msg: "Created system recommendation cron job", name: def.name, nextRun });
      }

      ensured += 1;
      jobs.push({ name: def.name, taskType: def.taskType, cronExpression: def.cronExpression });
    } catch (error) {
      logger.error({ msg: "Failed to ensure recommendation cron job", name: def.name, error });
    }
  }

  // Post-pass dedupe (v3.8.0): CronJob.name has NO unique constraint, so two
  // Netlify instances racing the findFirst-then-create above can leave
  // duplicate rows for the same system job. Migration-free fix: keep the
  // EARLIEST row per system name and delete the rest. Scoped strictly to the
  // six system names — user-created crons are never touched.
  const systemNames = definitions.map((d) => d.name);
  const systemCrons = await db8.orm.public.CronJob
    .where((r) => r.name.in(systemNames))
    .select("id", "name", "createdAt")
    .orderBy((r) => r.createdAt.asc())
    .all();

  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  for (const row of systemCrons) {
    if (seen.has(row.name)) {
      duplicateIds.push(row.id);
    } else {
      seen.add(row.name);
    }
  }

  if (duplicateIds.length > 0) {
    await db8.orm.public.CronJob.where((r) => r.id.in(duplicateIds)).deleteAndCount();
    logger.warn({
      msg: "Removed duplicate system cron jobs",
      count: duplicateIds.length,
      names: Array.from(seen),
    });
  }

  return { ensured, jobs };
}
