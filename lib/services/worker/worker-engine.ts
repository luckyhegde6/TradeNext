// lib/services/worker/worker-engine.ts
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { executeTask, recordSystemRunOutcome } from "./worker-service";
import { createTaskLogger, writeLog, resolveLogsDir } from "./worker-logger";
import { calculateNextRun } from "@/lib/cron-parser";
import { isDbUnavailableError, isPlanLimitBreakerOpen } from "@/lib/db-utils";
import { shouldSkipReap, getCachedAccelerateProbe } from "@/lib/services/accelerateProbe";
import { getCorrectedNow, getCronFrom } from "@/lib/services/timeCorrection";
import { isDegradedModeActive } from "@/lib/services/degradedMode";
import { canExecuteDegradedWork, degradedLeaseHolder } from "@/lib/services/degradedLeader";
import { isLeader } from "@/lib/services/leader";
import { enqueueDegradedTask, runDegradedQueueOnce } from "./degradedQueue";
import os from "os";

let workerInterval: NodeJS.Timeout | null = null;
let heartbeatInterval: NodeJS.Timeout | null = null;
const WORKER_ID = `worker-${os.hostname()}-${process.pid}`;
const HEARTBEAT_INTERVAL_MS = 300_000; // 5 min — reduces DB ops from ~1,440/day to ~288/day
// ─── DB-unavailable backoff (v3.20.3) ───────────────────────────────────────
// On a plan-limit hold (P6003) the DB rejects every call. Instead of failing
// the poll every 30s and flooding logs, grow the poll delay up to a cap; reset
// to the base interval after the first successful poll back.
const WORKER_POLL_BASE_MS = 30_000;
const WORKER_POLL_BACKOFF_MAX_MS = 300_000; // 5 min cap while DB is down
let workerCurrentIntervalMs = WORKER_POLL_BASE_MS;
let workerStopped = false;
let lastHeartbeatStatus: "idle" | "busy" = "idle";
let lastHeartbeatTaskId: string | undefined;

// ─── Stale-task reaping (v3.8.0, heartbeat-aware v3.12.0, timeout v3.16.0) ──
// A task left in "running" past STALE_MS is dead: the worker crashed, the
// Netlify background function hit its ~15-min cap, or an admin runNow was
// killed by the sync-function timeout. Reaping resets it to "failed" so the
// queue never wedges and monitoring shows the truth.
//
// v3.12.0: the reaper now checks WORKER LIVENESS first. The heartbeat interval
// is 60s, so a live worker's lastHeartbeat is never more than ~2 min old.
// Tasks/runs owned by a LIVE worker are legitimately in flight (e.g. the AI
// analysis loop running on another Netlify instance) — reaping them fails
// healthy work (prod 2026-08-16: healthy run 8715fd51 was killed by another
// instance's reaper 16 min after start, then the whole run was lost).
//
// v3.16.0: STALE_MS raised from 16→30 min because the daily-recommendations
// pipeline (screener + AI pre-flight + 100-stock AI analysis in 20 batches)
// legitimately takes 15–25 min on prod. The old 16-min limit killed healthy
// tasks mid-analysis. A separate TASK_TIMEOUT_MS (25 min) wraps executeTask()
// with Promise.race so even a truly stuck task is cleaned up predictably.
//
// v3.17.0: STALE_MS raised to 45 min, TASK_TIMEOUT_MS to 40 min because
// prod daily-recommendations still takes 30+ min on slow AI days (free-tier
// OpenRouter models + retries + 20 batches).
//
// v3.37.0 (issue #119): TASK_TIMEOUT_MS raised 40→240 min and a per-task BUSY
// heartbeat added (TASK_HEARTBEAT_MS below). The old "TASK_TIMEOUT_MS must
// stay below STALE_MS" rule is GONE: while a task is owned, pollAndExecute
// refreshes the Prisma worker_status heartbeat every TASK_HEARTBEAT_MS, so the
// cross-instance reaper keeps the owner in its ALIVE set and never reaps a
// healthy long-running task (prod: "Manual: Daily Recommendations (System)"
// reaped mid-flight because the 5-min liveness timer writes SQLite only, so
// the Prisma lastHeartbeat went stale and the owner looked dead). The 240-min
// ceiling is now just a last-resort safety net for a truly wedged task.
export const STALE_MS = Number(process.env.STALE_MS) || 45 * 60_000;
// C (durability hardening): a `pending` task that no live worker claimed within
// this TTL is auto-failed (honest, no silent pending) — it is NOT auto-retried
// and does NOT requeue. Pending normally clears in one 30s poll; a stuck
// `pending` on Netlify serverless usually means no warm instance drained the
// queue (the durability gap Spec 42 addresses) — auto-failing does not drain
// it, it only stops it sitting silently. Admin can `retry`/`runNow`. Conservative
// default 1h; `PENDING_STALE_MS=0` disables the sweep.
export const PENDING_STALE_MS = process.env.PENDING_STALE_MS === undefined ? 60 * 60_000 : Number(process.env.PENDING_STALE_MS);
// C (durability hardening): hard ceiling on any single task execution. Already
// BOUNDED via Promise.race; this just makes the bound configurable. Default is
// UNCHANGED (240 min) on purpose: recommendations (~25–35 min on prod),
// historical_price_sync, recommendation_performance, swing, deploy_prep and
// google_sheets_rescan are NOT yet chunked (Spec 42 §5.5), so lowering this
// below the longest legit task would break them. NOTE: this timeout rejects the
// outer Promise and frees the worker + records failure, but it CANNOT abort
// in-flight Prisma/HTTP — the underlying executeTask() may keep running in the
// background (the task row is already flipped to failed first). Single-execution
// safety on serverless still requires a bounded tick + stale reaping (Spec 42);
// on Netlify the platform itself kills the instance, and stale `running` is
// reaped → `failed`. Set TASK_TIMEOUT_MS lower only after chunking long tasks.
export const TASK_TIMEOUT_MS = Number(process.env.TASK_TIMEOUT_MS) || 240 * 60_000;
export const TASK_HEARTBEAT_MS = 240_000; // v3.37.0: busy heartbeat — keep Prisma worker_status fresh during a long task
const REAP_INTERVAL_MS = 300_000; // reaper throttled to once per 5 min (v3.30.x: was 1/min; each reap = up to 4 Prisma reads)
const WORKER_ALIVE_WINDOW_MS = 10 * 60_000; // 10 min — 2x heartbeat cadence (5 min)
// ─── SQLite-primary control plane (v3.25.x) ────────────────────────────────
// The 30s worker poll + 1-min reaper check-reads serve from the LOCAL SQLite
// mirror (zero Prisma) while the mirror is non-empty AND a control write
// happened within this window. When the mirror is empty/idle the read falls
// back to Prisma and re-seeds the mirror (per the user directive: "if sqlite
// is empty then fetch from prisma but write to sqlite"). The atomic CLAIM
// (updateMany) and the task-boundary liveness heartbeat stay on Prisma — they
// are the cross-instance coordination points and must never be per-instance.
const CONTROL_TTL_MS = 5 * 60_000; // poll mirror trusted for 5 min, then re-seed
// Task types that CREATE DailyRecommendationRun rows (runDailyRecommendations).
// A running run is legit only while one of these is executing on a live worker
// (runs carry no worker id of their own).
const RUN_PRODUCING_TASK_TYPES = ["recommendations"];
let lastReapAt = 0;

// ─── Cron spawn dedup (v3.8.0) ─────────────────────────────────────────────
// Multiple worker nodes or a slow job can otherwise stack duplicate
// executions for the same cron firing. Skip spawning while a task for the
// same cronJobId is pending/running within this window (still advance
// nextRun so the schedule keeps ticking).
const DEDUP_WINDOW_MS = 90 * 60_000;

/**
 * Start the background worker polling loop
 *
 * v3.20.1: Polling interval raised from 5s → 30s to cut DB reads from
 * ~17,280/day to ~2,880/day. 30s is still fast enough for admin-triggered
 * tasks and cron spawns. Combined with the 5-min heartbeat, total worker
 * DB ops drop from ~17,856/day to ~3,456/day.
 */
export function startWorker(pollingIntervalMs = 30_000) {
    if (workerInterval) {
        logger.info({ msg: "Worker engine already running", workerId: WORKER_ID });
        return;
    }

    logger.info({ msg: "Starting background worker engine", workerId: WORKER_ID, interval: pollingIntervalMs, heartbeatInterval: HEARTBEAT_INTERVAL_MS });

    workerCurrentIntervalMs = WORKER_POLL_BASE_MS;
    workerStopped = false;

    // Ensure a writable logs directory exists at startup — cwd/.next/server_logs
    // on local, os.tmpdir()/tradenext-logs on Netlify's read-only FS (v3.12.0;
    // the old mkdir of `.next/server_logs` threw ENOENT on every prod boot and
    // permanently disabled worker file logging).
    try {
        resolveLogsDir();
    } catch (e) {
        logger.warn({ msg: "Failed to initialize logs directory at startup", error: e instanceof Error ? e.message : String(e) });
    }

    // Task polling — self-rescheduling setTimeout so the delay can back off
    // when the DB is unavailable (plan-limit hold) and recover automatically.
    const pollOnce = async () => {
      try {
        await pollAndExecute();
        // Success → reset backoff to the base interval.
        if (workerCurrentIntervalMs !== WORKER_POLL_BASE_MS) {
          logger.info({ msg: "Worker DB recovered, resuming normal poll interval", workerId: WORKER_ID });
          workerCurrentIntervalMs = WORKER_POLL_BASE_MS;
        }
      } catch (error) {
        const dbDown = isDbUnavailableError(error);
        if (dbDown) {
          // Extend the backoff (up to the cap) and lower the log volume — the
          // DB being down is expected, not an anomaly to re-log every interval.
          workerCurrentIntervalMs = Math.min(
            Math.max(workerCurrentIntervalMs * 2, WORKER_POLL_BASE_MS * 2),
            WORKER_POLL_BACKOFF_MAX_MS,
          );
          logger.warn({
            msg: "Worker DB unavailable — backing off poll",
            workerId: WORKER_ID,
            nextPollMs: workerCurrentIntervalMs,
            error: error instanceof Error ? error.message : String(error),
          });
        } else {
          // Non-DB error — keep base interval and log at error level.
          logger.error({ msg: "Worker loop error", error: error instanceof Error ? error.message : String(error) });
        }
      }
      // Reschedule ourselves; workerInterval holds the next timeout handle.
      if (!workerStopped) {
        workerInterval = setTimeout(pollOnce, workerCurrentIntervalMs);
      }
    };

    workerInterval = setTimeout(pollOnce, WORKER_POLL_BASE_MS);

    // Initial reaping pass — clear anything stuck from a previous process
    // (e.g. an admin runNow killed by the sync-function timeout yesterday).
    maybeReap().catch(() => {});

    // Ping (idle heartbeat) — v3.22.0: written to the LOCAL SQLite backup only
    // (zero Prisma ops). The periodic idle ping no longer upserts `worker_status`
    // every 5 min; only STATEFUL transitions (busy / task-complete / stop) hit
    // Prisma so the stale-task reaper + admin dashboards keep an accurate view.
    heartbeatInterval = setInterval(async () => {
        try {
            await pingLiveness();
        } catch (error) {
            // Ignore heartbeat errors
        }
    }, HEARTBEAT_INTERVAL_MS);

    // Write initial stateful heartbeat (busy/idle) to Prisma on start.
    updateHeartbeat("idle").catch(() => {});
}

/** True while the poll loop is scheduled and has not been stopped. */
export function isWorkerRunning(): boolean {
    return workerInterval != null && !workerStopped;
}

/**
 * Stop all loops
 */
export function stopWorkerEngine() {
    workerStopped = true;
    if (workerInterval) {
        clearInterval(workerInterval);
        workerInterval = null;
    }
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }
    logger.info({ msg: "Worker engine stopped", workerId: WORKER_ID });
}

/**
 * Make sure the in-process worker engine is running on this instance.
 *
 * Enqueue helpers (spawnRegularTask/spawnAsyncTask) create a pending WorkerTask
 * row but cannot start the poll loop themselves, so on a serverless deploy the
 * task could sit pending until an admin pressed Start Services. This is the
 * wake-up: no-op when the engine already runs, otherwise claim the worker leader
 * lock (fail-closed) and start the loop.
 *
 * Returns true when the engine is running after the call, false when another
 * instance holds the lock. Never throws.
 */
export async function ensureWorkerEngine(): Promise<boolean> {
    if (isWorkerRunning()) return true;
    try {
        // Dynamic import avoids a static worker-engine ↔ leader cycle.
        const { acquireLeaderLock } = await import("@/lib/services/leader");
        const acquired = await acquireLeaderLock("worker", { failOpen: false });
        if (!acquired) return false;
        startWorker(30_000);
        return true;
    } catch (error) {
        logger.error({
            msg: "Failed to ensure worker engine",
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    }
}

/** Resolve the SQLite fallback singleton (lazy import, never throws). */
async function getSqliteControl() {
    try {
        const sqlite = await import("@/lib/sqlite");
        return sqlite.getSqliteFallback ? sqlite.getSqliteFallback() : null;
    } catch {
        return null;
    }
}

/** Parse a payload column that may be JSON-string or raw object. */
function safeJson(value: unknown): Record<string, unknown> {
    if (value == null) return {};
    if (typeof value === "object") return value as Record<string, unknown>;
    try {
        const parsed = JSON.parse(String(value));
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
        return {};
    }
}

/**
 * SQLite-primary pending-task discovery (v3.25.x).
 *
 * Serves the next pending task from the LOCAL SQLite mirror when the mirror is
 * fresh (`isControlMirrorFresh`) — eliminating the 30s-per-instance Prisma
 * read in steady state. When the mirror is empty or stale, falls back to a
 * Prisma findFirst and seeds the mirror so subsequent polls hit SQLite. The
 * authoritative atomic claim (updateMany) still runs on Prisma, so a stale
 * mirror can never double-execute a task.
 *
 * v3.30.x: when the Prisma fallback CONFIRMS the shared queue is empty but the
 * local mirror is non-empty, re-mark it fresh (`touchControlMirror`) so the
 * following CONTROL_TTL_MS of polls trust the confirmed-empty mirror instead
 * of re-reading Prisma every poll. The marker still expires, so this is a
 * per-TTL Prisma re-check, not a permanent blind spot.
 */
export async function discoverPendingTask(): Promise<any | null> {
    const sqlite = await getSqliteControl();
    const fresh =
        sqlite?.isReady &&
        typeof sqlite.isControlMirrorFresh === "function" &&
        sqlite.isControlMirrorFresh("worker_task", CONTROL_TTL_MS);

    if (fresh) {
        const rows = (sqlite.getWorkerTasks(50) || []) as Array<Record<string, unknown>>;
        const pending = rows
            .filter((r) => r.status === "pending")
            .sort(
                (a, b) =>
                    Number(b.priority) - Number(a.priority) ||
                    String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")),
            );
        const top = pending[0];
        if (top && top.id) {
            return {
                id: String(top.id),
                name: String(top.name ?? top.task_type ?? "task"),
                taskType: String(top.task_type ?? "unknown"),
                status: "pending",
                priority: Number(top.priority ?? 0),
                createdAt: top.created_at ? new Date(String(top.created_at)) : new Date(),
                startedAt: top.started_at ? new Date(String(top.started_at)) : null,
                assignedTo: top.assigned_to ? String(top.assigned_to) : null,
                cronJobId: top.cron_job_id ? String(top.cron_job_id) : null,
                payload: safeJson(top.payload),
            };
        }
        // Mirror is fresh but has no pending work — trust it, skip Prisma.
        return null;
    }

    const task = await db8.orm.public.WorkerTask
        .where({ status: "pending" })
        .orderBy([(r) => r.priority.desc(), (r) => r.createdAt.asc()])
        .first();
    if (task && sqlite?.upsertWorkerTask) {
        // Seed the local mirror so subsequent polls discover it via SQLite.
        sqlite.upsertWorkerTask(task);
    } else if (!task && sqlite?.touchControlMirror) {
        // v3.30.x: Prisma CONFIRMED the shared queue is empty. Re-mark the
        // local mirror fresh (non-empty gate enforced inside) so the next
        // CONTROL_TTL_MS of polls trust the confirmed-empty mirror instead of
        // re-reading Prisma every 30s (~120/hr → ~12/hr). The marker expires
        // again after CONTROL_TTL_MS, so cross-instance tasks surface on the
        // next periodic Prisma re-check; the atomic claim guards double-exec.
        sqlite.touchControlMirror("worker_task");
    }
    return task;
}

/**
 * v3.45.0 (spec 21) — the degraded branch, placed BEFORE every existing
 * breaker return.
 *
 * Finding F2: on a plan-limit hold these entry points hard-returned, so a
 * multi-day hold silently starved every cron on the box. This runs the
 * SQLite-backed queue instead, so the two work-accepting crons keep running.
 *
 * Order matters and is the whole safety argument (spec §E):
 *   1. mode active?   the degraded branch sits ABOVE the existing breaker
 *      return, so an inactive mode (`off`) falls through to the unchanged
 *      `isPlanLimitBreakerOpen()` return below and today's behaviour is
 *      restored exactly — while `force`/`threshold` engage WITHOUT waiting for
 *      a hold (preemptive F7: the user's explicit choice to serve mirror data
 *      on a healthy DB rather than keep burning the plan budget). Gating this
 *      on the breaker instead would make threshold/force cosmetic — the admin
 *      panel would report ACTIVE while every tick still ran the Prisma path.
 *   2. leader lease?  exactly ONE instance drains, so removing the breaker
 *      gate does not reintroduce N-instance duplicate side effects (F5).
 *      `canExecuteDegradedWork()` is itself split by DB availability: Prisma's
 *      election while the breaker is closed, the fail-closed Blobs lease while
 *      it is open — so single-writer holds on both sides.
 *
 * Returns true when the degraded path handled the tick and the caller must NOT
 * continue into the Prisma path.
 */
async function runDegradedPathIfActive(source: "poll" | "cron"): Promise<boolean> {
    if (!isDegradedModeActive()) return false;
    // Election BEFORE any enqueue/drain: a non-leader that enqueued would push
    // work another instance then runs, and a non-leader that drained would
    // double-execute. Fail-closed on the lease — a degraded tick that skips is
    // recoverable, a duplicated irreversible send is not.
    if (!(await canExecuteDegradedWork())) return false;

    // Enqueue before drain so ONE tick both picks up newly-due work and runs the
    // backlog, instead of a job waiting a full extra tick to be noticed as due.
    if (source === "cron") await enqueueDueCronJobsFromMirror();

    try {
        const { executeDegradedTask } = await import("./degradedExecutor");
        const result = await runDegradedQueueOnce({
            execute: executeDegradedTask,
            leaderId: degradedLeaseHolder(),
        });
        if (result.claimed > 0 || result.requeuedStale > 0) {
            logger.info({ msg: "Degraded queue drained", source, ...result });
        }
    } catch (err) {
        // Never let queue bookkeeping kill the worker loop.
        logger.error({
            msg: "Degraded queue drain failed",
            source,
            error: err instanceof Error ? err.message : String(err),
        });
    }
    return true;
}

/**
 * Enqueue every cron job the LOCAL mirror says is due.
 *
 * The schedule is readable without Prisma because `cron_job` is one of the
 * three control mirrors `syncFromPrisma` keeps current. Without this the
 * degraded queue would never receive work — the exact inverse of the Lesson 153
 * defect (a queue that accepts work and never runs it would become a queue that
 * runs nothing because nothing is ever enqueued).
 *
 * `next_run` is deliberately NOT advanced. The mirror is overwritten wholesale
 * by the next successful `syncFromPrisma`, so a local advance would not survive
 * and would only mask the double-fire. Repeat-fire cadence during a hold is
 * governed by the enqueue dedup window (90 min), which is the operator knob.
 */
async function enqueueDueCronJobsFromMirror(): Promise<void> {
    const sqlite = await getSqliteControl();
    if (!sqlite?.isReady?.()) return;
    const due = sqlite.getDueCronJobsFromMirror?.(getCorrectedNow(), 50) ?? [];
    for (const job of due) {
        enqueueDegradedTask({
            id: job.id,
            name: job.name,
            taskType: job.taskType,
            cronExpression: job.cronExpression,
            config: job.config,
        });
    }
    if (due.length > 0) {
        logger.info({ msg: "Degraded: enqueued due cron jobs from mirror", count: due.length });
    }
}

/**
 * Poll for pending tasks and execute them one by one
 *
 * Exported for tests.
 */
export async function pollAndExecute() {
    // 1. Reap stale in-flight tasks (throttled to 1/5min) so a wedged
    // "running" task never blocks new work.
    await maybeReap();

    // v3.45.0 (spec 21): degraded branch first — see runDegradedPathIfActive.
    if (await runDegradedPathIfActive("poll")) return;

    // v3.23.x (user directive): when the Prisma plan-limit breaker is OPEN
    // (account on hold / DB down), skip the pending-task discovery read
    // entirely. The claim below (atomic updateMany) would fail-fast on the held
    // DB anyway, so the findFirst is pure waste — and it was the direct source
    // of the prod "Worker DB unavailable — backing off poll" noise every 30s ×
    // 5 instances once the hold hit. Nothing can be claimed while Prisma is
    // down; the poll simply no-ops and re-checks after the breaker closes
    // (backoff handles the reschedule). All read-mirrors (worker_task etc.)
    // stay servable from SQLite during the hold.
    if (isPlanLimitBreakerOpen()) return;

    // 2. Pick up next pending task (SQLite-primary with Prisma fallback + seed)
    const task = await discoverPendingTask();
    if (!task) return;

    // 2. Claim the task
    // We use updateMany with status: "pending" to ensure atomicity
    const updateResult = await db8.orm.public.WorkerTask
        .where({ id: task.id, status: "pending" })
        .updateAndCount({
            status: "running",
            assignedTo: WORKER_ID,
            startedAt: new Date(),
        });

    if (updateResult === 0) return; // Already picked up by another worker node

    // Update tracked status (will be written to DB by heartbeat interval)
    lastHeartbeatStatus = "busy";
    lastHeartbeatTaskId = task.id;
    // Write immediate heartbeat for task start (important for real-time status)
    await updateHeartbeat("busy", task.id);
    // v3.37.0 (issue #119): periodic BUSY heartbeat while we own this task.
    // The 5-min liveness timer writes SQLite ONLY (`pingLiveness`), so without
    // this the Prisma worker_status.lastHeartbeat goes stale ~10 min into a
    // long task and a cross-instance reaper considers us dead — reaping the
    // healthy running task (prod: "Manual: Daily Recommendations (System)"
    // reaped by worker-169.254.80.183). Cleared in finally below.
    const taskHeartbeatTimer = setInterval(() => {
        updateHeartbeat("busy", task.id).catch(() => {});
    }, TASK_HEARTBEAT_MS);
    taskHeartbeatTimer.unref?.();
    const taskLogger = createTaskLogger(task.id);
    await taskLogger.info(`Worker ${WORKER_ID} started task: ${task.name} [${task.taskType}]`);

    try {
        // 3. Execute the task logic with a hard timeout.
        // v3.17.0: TASK_TIMEOUT_MS raised to 40 min — the daily-recommendations
        // pipeline (screener + AI pre-flight + 100-stock AI analysis in 20
        // batches × 5 concurrent) legitimately takes 25–35 min on prod with
        // free-tier OpenRouter models.
        // v3.37.0 (issue #119): TASK_TIMEOUT_MS raised to 240 min as a pure
        // last-resort safety net — a legitimately slow task is no longer
        // failed by the old timeout-vs-STALE_MS race because the busy
        // heartbeat keeps its owner alive for the reaper. When the timeout
        // does fire, executeTask() continues in the background (we can't abort
        // Prisma/HTTP calls cleanly), but the worker is free to pick up new
        // work and the cron ledger gets the failure recorded here (before the
        // failed-status write).
        const executePromise = executeTask(task.id, task.taskType, (task.payload as any) || {});
        const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Task timed out after ${Math.round(TASK_TIMEOUT_MS / 60000)} min`)), TASK_TIMEOUT_MS),
        );
        const result = await Promise.race([executePromise, timeoutPromise]);

        // 4. Update task status with final result
        await db8.orm.public.WorkerTask.where({ id: task.id }).update({
            status: result.success ? "completed" : "failed",
            completedAt: new Date(),
            result: (result.result as any) || null,
            error: result.error || null,
        });
        // Keep the local SQLite mirror in sync so this task disappears from the
        // poll mirror's pending set (non-fatal; Prisma remains authoritative).
        const sql = await getSqliteControl();
        sql?.upsertWorkerTask?.({
            id: task.id,
            name: task.name,
            taskType: task.taskType,
            status: result.success ? "completed" : "failed",
            completedAt: new Date(),
            error: result.error || null,
            payload: task.payload,
            assignedTo: WORKER_ID,
            cronJobId: (task as any).cronJobId ?? null,
        });

        await taskLogger.info(`Task ${task.id} finished with status: ${result.success ? "completed" : "failed"}`);
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        // v3.37.0 (issue #119): record the cron-ledger FAILURE first — the
        // guard inside recordSystemRunOutcome requires the task status to
        // still be "running". A late background continuation of executeTask()
        // (we can't abort it after the timeout) will then skip: the status is
        // flipped to "failed" below before that continuation finishes.
        await recordSystemRunOutcome(task.id, task.taskType, false);
        await db8.orm.public.WorkerTask.where({ id: task.id }).update({
            status: "failed",
            completedAt: new Date(),
            error: errorMessage,
        });
        const sql2 = await getSqliteControl();
        sql2?.upsertWorkerTask?.({
            id: task.id,
            name: task.name,
            taskType: task.taskType,
            status: "failed",
            completedAt: new Date(),
            error: errorMessage,
            payload: task.payload,
            assignedTo: WORKER_ID,
            cronJobId: (task as any).cronJobId ?? null,
        });
        await taskLogger.error(`Task ${task.id} execution failed`, error);
    } finally {
        // Stop the per-task busy heartbeat (v3.37.0, issue #119)
        clearInterval(taskHeartbeatTimer);
        // Update tracked status — heartbeat interval will write to DB on next tick
        lastHeartbeatStatus = "idle";
        lastHeartbeatTaskId = undefined;
        // Write immediate heartbeat for task end
        await updateHeartbeat("idle");
    }
}

/**
 * Reap stale in-flight tasks: WorkerTasks stuck in "running" for longer than
 * `staleMs` (they are dead — worker crashed or the process was restarted
 * killed at the Netlify 15-min cap) and DailyRecommendationRuns stuck in
 * "running" (keyed on createdAt — that model has no startedAt).
 *
 * v3.12.0 heartbeat-awareness: only tasks whose owning worker is DEAD (no
 * WorkerStatus row, or lastHeartbeat older than WORKER_ALIVE_WINDOW_MS) are
 * reaped. Runs are reaped only while NO live worker is executing a
 * run-producing task ("recommendations"). If liveness can't be determined
 * (heartbeat lookup fails) the reaper skips everything — fail-safe: never
 * kill work we can't prove is dead.
 *
 * Exported for tests and the cleanup tooling.
 *
 * v3.25.x note: the liveness reads in this reaper (alive-worker heartbeats +
 * running-task owners) INTENTIONALLY stay on Prisma. They are CROSS-INSTANCE
 * coordination reads — a local per-instance SQLite mirror only holds this
 * process's data, so serving liveness from it would blind the reaper to other
 * Netlify instances and risk reaping their live work (the v3.12.0 prod bug).
 * They are also low-frequency (≤1/min, breaker-guarded) — not the 30s poll
 * noise the SQLite-primary directive targets.
 */
export async function reapStaleWorkerTasks(staleMs: number = STALE_MS): Promise<{ reapedTasks: number; reapedRuns: number }> {
    // v3.23.x (user directive): when the Prisma plan-limit breaker is OPEN
    // (account on hold / DB down), skip the read+sweep entirely and report
    // "nothing reaped". The stale reaper exists to keep the QUEUE healthy when
    // Prisma is UP; during a hold spraying read queries just adds to the
    // breaker storm the prod logs showed ("Stale worker-task reap failed" every
    // minute once the hold hit). Nothing runs while the DB is down, so nothing
    // can go truly stale in a way that blocks a future run — ready to sweep the
    // moment the breaker closes.
    if (isPlanLimitBreakerOpen()) {
        return { reapedTasks: 0, reapedRuns: 0 };
    }
    // v3.49.0 (Spec 28): Accelerate can be NETWORK-unreachable without the
    // plan-limit breaker opening (prod 2026-10-11: "Stale recommendation-run reap
    // failed … Unable to connect to the Accelerate API" every minute). When the
    // TTL-cached SELECT 1 probe answers unreachable, skip the whole 4-read sweep
    // and report "nothing reaped" — the sweep resumes automatically once the
    // probe turns ok again.
    if (await shouldSkipReap()) {
        const probe = getCachedAccelerateProbe();
        logger.warn({
            msg: "Skipping stale reap — Accelerate unreachable",
            probeId: probe?.probeId,
            checkedAt: probe?.checkedAt,
        });
        return { reapedTasks: 0, reapedRuns: 0 };
    }
    const cutoff = new Date(Date.now() - staleMs);
    let reapedTasks = 0;
    let reapedRuns = 0;

    let aliveWorkerIds: Set<string> | null = null;
    try {
        const aliveWorkers = await db8.orm.public.WorkerStatus
            .where((r) => r.lastHeartbeat.gte(new Date(Date.now() - WORKER_ALIVE_WINDOW_MS)))
            .select("workerId")
            .all();
        aliveWorkerIds = new Set(aliveWorkers.map((w) => w.workerId));
    } catch (error) {
        logger.warn({
            msg: "Alive-worker lookup failed — skipping reap (fail-safe)",
            error: error instanceof Error ? error.message : String(error),
        });
        return { reapedTasks: 0, reapedRuns: 0 };
    }

    try {
        const tasks = await db8.orm.public.WorkerTask
            .where({ status: "running" })
            .where((r) => r.startedAt.lte(cutoff))
            .select("id", "assignedTo", "taskType")
            .all();
        // Only reap tasks with NO owner or a DEAD owner — a task running on a
        // live worker is a legitimately long-running job (e.g. the AI analysis
        // loop), not a wedged one.
        const reapable = tasks.filter((t) => !t.assignedTo || !aliveWorkerIds!.has(t.assignedTo));
        if (reapable.length > 0) {
            // v3.37.0 (issue #119): record the cron-ledger OUTCOME (failed)
            // BEFORE the status write — the guard requires "running". Both
            // calls are non-throwing; a task whose background executeTask()
            // already completed in between skips on the status guard (no
            // double-record).
            for (const t of reapable) {
                await recordSystemRunOutcome(t.id, t.taskType, false);
            }
            await db8.orm.public.WorkerTask
                .where((r) => r.id.in(reapable.map((t) => t.id)))
                .updateAndCount({
                    status: "failed",
                    completedAt: new Date(),
                    error: `Reaped by ${WORKER_ID}: task ran past ${Math.round(staleMs / 60000)} min without completing`,
                });
            reapedTasks = reapable.length;
            logger.warn({
                msg: "Reaped stale worker tasks",
                count: reapedTasks,
                skippedLiveOwners: tasks.length - reapable.length,
                cutoff: cutoff.toISOString(),
            });
        }
    } catch (error) {
        logger.warn({ msg: "Stale worker-task reap failed", error: error instanceof Error ? error.message : String(error) });
    }

    try {
        // Runs carry no worker id — a running run is legit ONLY while its
        // producing task ("recommendations") is executing on a LIVE worker.
        const liveProducers = await db8.orm.public.WorkerTask
            .where({ status: "running" })
            .where((r) => r.taskType.in(RUN_PRODUCING_TASK_TYPES))
            .where((r) => r.assignedTo.in([...aliveWorkerIds!]))
            .select("id")
            .all();

        const runs = await db8.orm.public.DailyRecommendationRun
            .where({ status: "running" })
            .where((r) => r.createdAt.lte(cutoff))
            .select("id")
            .all();
        if (runs.length > 0) {
            if (liveProducers.length > 0) {
                logger.debug({
                    msg: "Skipped run reap — live producer task in flight",
                    runCount: runs.length,
                    liveProducers: liveProducers.length,
                });
            } else {
                await db8.orm.public.DailyRecommendationRun
                    .where((r) => r.id.in(runs.map((run) => run.id)))
                    .updateAndCount({
                        status: "failed",
                        completedAt: new Date(),
                        errorMessage: `Reaped by ${WORKER_ID}: run past ${Math.round(staleMs / 60000)} min without completing`,
                    });
                reapedRuns = runs.length;
                logger.warn({ msg: "Reaped stale recommendation runs", count: reapedRuns, cutoff: cutoff.toISOString() });
            }
        }
    } catch (error) {
        logger.warn({ msg: "Stale recommendation-run reap failed", error: error instanceof Error ? error.message : String(error) });
    }

    // C (durability hardening): auto-fail STALE PENDING tasks. A `pending` task
    // no worker claimed within PENDING_STALE_MS is never going to run; mark it
    // `failed` instead of leaving it silently pending. NOT requeued; NOT counted
    // in reapedTasks (that tracks stale `running`); does NOT call
    // recordSystemRunOutcome (that path requires status "running"). Disabled
    // with PENDING_STALE_MS=0. Skipped entirely when DB/probe is unavailable
    // (we already returned early above). Read-then-write: no DB write when
    // nothing is stale (op-budget-sensitive); re-assert status=pending in the
    // write so a concurrent claim can't be clobbered.
    if (PENDING_STALE_MS > 0) {
        try {
            const pendingCutoff = new Date(Date.now() - PENDING_STALE_MS);
            const stalePending = await db8.orm.public.WorkerTask
                .where({ status: "pending" })
                .where((r) => r.createdAt.lte(pendingCutoff))
                .select("id")
                .all();
            if (stalePending.length > 0) {
                const res = await db8.orm.public.WorkerTask
                    .where((r) => r.id.in(stalePending.map((t) => t.id)))
                    .where({ status: "pending" })
                    .updateAndCount({
                        status: "failed",
                        completedAt: new Date(),
                        error: `Reaped by ${WORKER_ID}: pending past ${Math.round(PENDING_STALE_MS / 60000)} min without being claimed`,
                    });
                logger.warn({ msg: "Reaped stale pending tasks", count: res, pendingCutoff: pendingCutoff.toISOString() });
            }
        } catch (error) {
            logger.warn({ msg: "Stale pending reap failed", error: error instanceof Error ? error.message : String(error) });
        }
    }

    return { reapedTasks, reapedRuns };
}

/** Throttled wrapper — the poll loop calls this every 5s but DB work runs ≤1/5min. */
async function maybeReap(): Promise<void> {
    if (Date.now() - lastReapAt < REAP_INTERVAL_MS) return;
    lastReapAt = Date.now();
    await reapStaleWorkerTasks();
}

/** Structural type for the fields spawnDueCronJob needs from a CronJob row. */
export interface DueCronJob {
    id: string;
    name: string;
    taskType: string;
    cronExpression: string;
    config?: unknown;
}

/**
 * Spawn a worker task for one due cron job.
 *
 * Shared by the 60s poll scheduler (checkScheduledJobs) and the in-process
 * node-cron daemon (cron-daemon.ts) so both paths behave identically:
 *   - Dedup guard (v3.8.0): if a task for this cron job is already
 *     pending/running within the window, skip spawning — a busy job
 *     or a second server instance must not stack duplicate executions.
 *     nextRun is still advanced so the schedule keeps ticking.
 *   - Payload defaults (indexName) derived from taskType.
 *   - nextRun advanced via calculateNextRun after a successful spawn.
 */
export async function spawnDueCronJob(job: DueCronJob): Promise<void> {
    // v3.45.0 (spec 21): direct callers (admin runNow, tools) reach this
    // without passing checkScheduledJobs, and the very first thing below is a
    // Prisma dedup read. Under an engaged degraded mode the job must still be
    // recorded — including when the breaker is CLOSED and the mode is
    // threshold/force-engaged (spec §E: mode alone gates the branch) — so hand
    // it to the durable queue instead of reaching for Prisma. The dedup read is
    // skipped here deliberately — the queue's own enqueue is idempotent within
    // its window, which is what makes a double enqueue harmless.
    if (isDegradedModeActive()) {
        const id = enqueueDegradedTask({
            id: job.id,
            name: job.name,
            taskType: job.taskType,
            cronExpression: job.cronExpression,
            config: job.config,
        });
        logger.info({
            msg: "Cron spawn deferred to degraded queue",
            jobName: job.name,
            jobId: job.id,
            degradedTaskId: id,
        });
        return;
    }

    const { spawnCronTask } = await import("./task-orchestrator");

    logger.info({ msg: "Cron job due, spawning task", jobName: job.name, jobId: job.id, taskType: job.taskType });

    const existing = await db8.orm.public.WorkerTask
        .where({ cronJobId: job.id })
        .where((r) => r.status.in(["pending", "running"]))
        .where((r) => r.createdAt.gte(new Date(Date.now() - DEDUP_WINDOW_MS)))
        .select("id", "name")
        .first();
    if (existing) {
        logger.info({
            msg: "Skipping cron spawn — task already pending/running",
            jobName: job.name,
            jobId: job.id,
            existingTaskId: existing.id,
        });
        await db8.orm.public.CronJob.where({ id: job.id }).update({
            nextRun: calculateNextRun(job.cronExpression, getCronFrom()),
            updatedAt: new Date()
        });
        return;
    }

    // Build payload with default indexName based on task type
    let payload = (job.config as Record<string, unknown>) || {};

    // Add default indexName if not specified in config
    if (!payload.indexName) {
        if (job.taskType === 'stock_sync' || job.taskType === 'market_data') {
            payload = { ...payload, indexName: "NIFTY TOTAL MARKET" };
        } else if (job.taskType === 'corp_actions' || job.taskType === 'events_fetch') {
            payload = { ...payload, indexName: "NIFTY 50" };
        }
    }

    await spawnCronTask(job.id, {
        name: `Scheduled: ${job.name}`,
        taskType: job.taskType,
        payload,
        // System-managed jobs (e.g. recommendation crons upserted by
        // ensureRecommendationCrons) carry a systemManaged flag so the
        // spawned task is marked triggeredBy: "system" for audit.
        triggeredBy: (job.config as Record<string, unknown>)?.systemManaged === true ? "system" : "cron",
    });

    // Calculate and update next run time
    await db8.orm.public.CronJob.where({ id: job.id }).update({
        nextRun: calculateNextRun(job.cronExpression, getCronFrom()),
        updatedAt: new Date()
    });
}

// ─── Missed-tick catch-up (Spec 24; run-any-overdue per Spec 25) ────────────
// Netlify suspends the persistent process between requests and recycles it
// roughly every 2h, so a node-cron tick that lands while the instance is
// suspended/recycled is simply MISSED (log: `WARN [NODE-CRON] missed
// execution`). Nothing re-scans `nextRun` afterwards, so once-daily jobs
// (Daily Recommendations, Rec Performance, Daily Market Sync) were dropped
// for the day.
//
// Spec 25: the cron daemon's 5-min resync tick calls this and runs EVERY
// active job whose `nextRun` is in the past, regardless of how late it is.
// The old ">15 min late ⇒ skip + advance" window silently dropped the
// once-daily jobs above, whose tick is missed by up to ~2h of suspension.
// Dedup on the spawn is the real double-fire guard (`spawnDueCronJob` skips
// while a task for the same cronJobId is pending/running within
// `DEDUP_WINDOW_MS`); a late run is better than a silently-dropped one, and
// no live production state depends on the old skip behaviour.
//
// Under an engaged degraded mode (Prisma plan-limit hold / DB down) the tick
// hands off to the durable SQLite queue via `runDegradedPathIfActive("cron")`
// — leader-gated, it enqueues every mirror-due job (90-min dedup) and drains
// it. Before Spec 25 this branch returned `{0,0}` and the hold had NO recovery
// path: the only enqueuer, `checkScheduledJobs`, was never started in prod.
// `now` is injectable for tests; defaults to the corrected clock.
export async function catchUpMissedCronJobs(options?: {
    now?: Date;
}): Promise<{ recovered: number; skipped: number }> {
    const now = options?.now ?? getCorrectedNow();

    // Degraded hold: the durable SQLite queue is the designed recovery path.
    if (isDegradedModeActive() || isPlanLimitBreakerOpen()) {
        await runDegradedPathIfActive("cron");
        return { recovered: 0, skipped: 0 };
    }

    const dueJobs = await db8.orm.public.CronJob
        .where({ isActive: true })
        .where((r) => r.nextRun.lte(now))
        .all();
    if (dueJobs.length === 0) return { recovered: 0, skipped: 0 };

    let recovered = 0;
    for (const job of dueJobs) {
        // The SQL `WHERE nextRun <= now` excludes NULLs, but a caller/mock can
        // still hand us a row without one — and a non-Date nextRun can't be
        // "overdue" (spawning it would loop forever advancing from undefined).
        if (!(job.nextRun instanceof Date)) continue;
        try {
            await spawnDueCronJob(job);
            recovered++;
        } catch (error) {
            logger.error({ msg: "Failed to spawn missed cron job", jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        }
    }
    if (recovered > 0) {
        logger.info({ msg: "Recovered overdue cron jobs", recovered });
    }
    return { recovered, skipped: 0 };
}

// ─── Day-level recommendations catch-up (Spec 30) ───────────────────────────
// `catchUpMissedCronJobs` (Spec 24/25) recovers jobs whose `nextRun` is in the
// past — but a weekday run that FAILED silently (or an instance that was cold
// across the whole 04:30 UTC window) leaves `nextRun` advanced, so nothing
// re-fires and the page stays stale for days (prod 2026-10-11: failed run from
// 2026-09-04). This guard adds DAY-level semantics: on a weekday after the
// scheduled fire time, with no successful run today and none in flight, enqueue
// exactly ONE catch-up. It NEVER changes the cron schedule (weekend NSE-closed
// runs stay off) and is leader-only (single writer).
//
// Safety (all must pass): breaker/degraded closed · leader · weekday (UTC) ·
// now ≥ 04:30 UTC · no completed+AI run today · no pending/running rec task
// within the dedup window. `now` is injectable for tests.
export async function ensureDailyRecommendationRan(
    now: Date = getCorrectedNow()
): Promise<{ enqueued: boolean; reason: string | null }> {
    // Degraded hold: the durable SQLite queue is the designed recovery path —
    // never Prisma-enqueue here.
    if (isPlanLimitBreakerOpen() || isDegradedModeActive()) {
        return { enqueued: false, reason: "degraded" };
    }

    // Leader-only: one instance enqueues so N instances never double-fire.
    // C (durability hardening): fail-closed — DB-down is not proof of leadership.
    if (!(await isLeader("worker", { failOpen: false }))) {
        logger.debug({ msg: "Recommendations catch-up skipped (not leader)" });
        return { enqueued: false, reason: "not-leader" };
    }

    // Weekday guard (UTC 0=Sun..6=Sat). NSE is closed on weekends — the schedule
    // is Mon–Fri and that is correct; do NOT catch up on weekends.
    const dow = now.getUTCDay();
    if (dow === 0 || dow === 6) {
        logger.debug({ msg: "Recommendations catch-up skipped (weekend)", dow });
        return { enqueued: false, reason: "weekend" };
    }

    // Fire time guard: before 04:30 UTC the cron will still fire normally.
    const fireTodayMs = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        4,
        30,
        0
    );
    if (now.getTime() < fireTodayMs) {
        logger.debug({ msg: "Recommendations catch-up skipped (before window)", now: now.toISOString() });
        return { enqueued: false, reason: "before-window" };
    }

    // Day-level guard: a successful run today ⇒ nothing to do.
    const { hasSuccessfulRunToday } = await import("@/lib/services/dailyRecommendationService");
    if (await hasSuccessfulRunToday(now)) {
        logger.debug({ msg: "Recommendations catch-up skipped (already ran today)" });
        return { enqueued: false, reason: "already-ran" };
    }

    // v3.50.0 (Spec 30 follow-up): enforce "at most ONE catch-up per day".
    // `hasSuccessfulRunToday()` stays FALSE for the whole day while a run fails
    // on EVERY stock (Spec 29 keeps the last good run, so no completed+AI run is
    // recorded). The old guard therefore treated every 5-min resync tick as "the
    // run was missed" and re-enqueued a full pipeline run — prod 2026-10-14/15
    // logged ~70 runs and ~70 duplicate "AI Analysis Unavailable" Telegram
    // notices in a single day. Spec 30 §4B/§16 promises exactly ONE retry; cap
    // the retry here so the loop cannot run all day. The scheduled cron run is a
    // separate task (triggeredBy "system"), so this never suppresses it.
    try {
        const utcDayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        const alreadyCaughtUp = (await db8.orm.public.WorkerTask
            .where({ taskType: "recommendations", triggeredBy: "catchup" })
            .where((r) => r.createdAt.gte(utcDayStart))
            .aggregate((a) => ({ n: a.count() }))).n;
        if (alreadyCaughtUp > 0) {
            logger.debug({ msg: "Recommendations catch-up skipped (already enqueued today)" });
            return { enqueued: false, reason: "already-enqueued-today" };
        }
    } catch (error) {
        logger.warn({
            msg: "Recommendations catch-up dedup check failed — skipping this tick",
            error: error instanceof Error ? error.message : String(error),
        });
        return { enqueued: false, reason: "dedup-check-failed" };
    }

    // In-flight guard: a pending/running recommendations task within the window
    // (mirrors the 90-min spawn dedup) ⇒ the run is already on its way.
    try {
        const inFlight = await db8.orm.public.WorkerTask
            .where({ taskType: "recommendations" })
            .where((r) => r.status.in(["pending", "running"]))
            .where((r) => r.createdAt.gte(new Date(now.getTime() - DEDUP_WINDOW_MS)))
            .select("id")
            .first();
        if (inFlight) {
            logger.debug({ msg: "Recommendations catch-up skipped (task in flight)", taskId: inFlight.id });
            return { enqueued: false, reason: "in-flight" };
        }
    } catch (error) {
        logger.warn({
            msg: "Recommendations catch-up in-flight check failed — skipping this tick",
            error: error instanceof Error ? error.message : String(error),
        });
        return { enqueued: false, reason: "in-flight-check-failed" };
    }

    // All guards passed — enqueue exactly one catch-up run.
    try {
        const { spawnRegularTask } = await import("./task-orchestrator");
        const task = await spawnRegularTask({
            name: "Catch-up: Daily Recommendations",
            taskType: "recommendations",
            triggeredBy: "catchup",
            payload: { source: "catchup", reason: "missed-daily-window" },
        });
        // Audit only on an actual enqueue (Spec 30 §9) — never on a skip.
        try {
            const { createAuditLog } = await import("@/lib/audit");
            void createAuditLog({
                action: "RECOMMENDATIONS_CATCHUP",
                resource: "recommendations",
                responseStatus: 200,
                metadata: {
                    scope: "day",
                    hadRun: false,
                    reason: "missed-daily-window",
                    taskId: task.id,
                },
            });
        } catch (auditErr) {
            logger.warn({
                msg: "Recommendations catch-up audit failed",
                error: auditErr instanceof Error ? auditErr.message : String(auditErr),
            });
        }
        logger.info({ msg: "Recommendations catch-up enqueued", taskId: task.id });
        return { enqueued: true, reason: "missed-daily-window" };
    } catch (error) {
        logger.error({
            msg: "Recommendations catch-up enqueue failed",
            error: error instanceof Error ? error.message : String(error),
        });
        return { enqueued: false, reason: "enqueue-failed" };
    }
}

/**
 * Reset a task to 'pending' if it is still safely requeueable (used when the
 * worker comes back from a restart and finds tasks it was mid-flight on).
 */

// v3.22.0: idle heartbeat → LOCAL SQLite (`_backup_meta`), zero Prisma ops.
// Called by the periodic 5-min timer. `updateHeartbeat` (Prisma) is reserved
// for STATEFUL transitions (busy/task-complete/stop) so the stale-task reaper
// and admin dashboards keep a correct cross-instance view without per-tick
// DB traffic.
//
// v3.37.0 (issue #119): this periodic tick writes SQLite ONLY — during a LONG
// task the Prisma worker_status.lastHeartbeat went stale ~10 min into
// execution and the cross-instance reaper considered the owner dead, reaping
// the healthy running task. pollAndExecute now runs its OWN busy-heartbeat
// interval (TASK_HEARTBEAT_MS) while it owns a task, keeping the Prisma row
// fresh so a live owner is never reaped mid-flight.
async function pingLiveness(): Promise<void> {
    try {
        const sqlite = await import("@/lib/sqlite");
        const s = sqlite.getSqliteFallback();
        if (s?.isReady()) {
            const mem = process.memoryUsage();
            s.writeLivenessHeartbeat("worker", {
                workerId: WORKER_ID,
                workerName: os.hostname(),
                status: lastHeartbeatStatus,
                currentTaskId: lastHeartbeatTaskId || null,
                memoryUsageMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
            });
        }
    } catch {
        // Heartbeat failures are non-fatal — the worker loop keeps running.
    }
}

/**
 * Update worker heartbeat in worker_status table
 */
async function updateHeartbeat(status: "idle" | "busy", currentTaskId?: string) {
    try {
        const mem = process.memoryUsage();
        const existing = await db8.orm.public.WorkerStatus.where({ workerId: WORKER_ID }).first();
        if (existing) {
            await db8.orm.public.WorkerStatus.where({ id: existing.id }).update({
                status,
                currentTaskId: currentTaskId || null,
                lastHeartbeat: new Date(),
                memoryUsage: mem.heapUsed / 1024 / 1024,
                cpuUsage: os.loadavg()[0],
            });
        } else {
            await db8.orm.public.WorkerStatus.create({
                workerId: WORKER_ID,
                workerName: os.hostname(),
                status,
                currentTaskId: currentTaskId || null,
                lastHeartbeat: new Date(),
                memoryUsage: mem.heapUsed / 1024 / 1024,
                cpuUsage: os.loadavg()[0],
            });
        }
    } catch (error) {
        // Ignore heartbeat errors
    }
}

// calculateNextRun is imported from "@/lib/cron-parser" (shared, testable).
