// lib/services/worker/task-orchestrator.ts
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";

/**
 * Seed the LOCAL SQLite mirror with a freshly created task so SQLite-first
 * worker polls (discoverPendingTask) can discover it immediately instead of
 * waiting for the mirror to go stale and fall back to Prisma. Task CREATION
 * stays on Prisma — the cross-instance atomic claim needs the shared row — but
 * the local mirror copy is what the 30s poll reads in steady state.
 * Non-fatal: a mirror hiccup must never block task creation.
 */
async function seedTaskMirror(task: {
  id: string;
  name: string;
  taskType: string;
  priority: number;
  status: string;
  createdAt: Date;
  payload?: unknown;
  assignedTo?: string | null;
  cronJobId?: string | null;
}) {
  try {
    const sqlite = await import("@/lib/sqlite");
    sqlite.getSqliteFallback?.()?.upsertWorkerTask?.(task);
  } catch {
    /* non-fatal */
  }
}

/**
 * Wake the in-process worker engine after an enqueue so the new pending task is
 * not stranded on a serverless instance that never started the loop. Fire and
 * forget: a failure here must never break task creation.
 */
function wakeWorkerEngine() {
  void import("@/lib/services/worker/worker-engine")
    .then((engine) => engine.ensureWorkerEngine())
    .catch(() => {
      /* non-fatal */
    });
}

/**
 * Task Orchestrator — central service for spawning and tracking tasks across categories.
 *
 * - spawnCronTask:    Creates a worker task linked to a CronJob (taskCategory: "cron")
 * - spawnAsyncTask:   Creates a worker task for background processing (taskCategory: "async")
 * - spawnRegularTask: Creates an on-demand admin task (taskCategory: "regular")
 * - logTaskEvent:     Writes a granular event entry to the TaskEvent table
 * - getTaskWithEvents / getTaskStats: Read helpers for the UI
 */

// Valid event types for the TaskEvent table
export type TaskEventType =
    | "task_created"
    | "task_started"
    | "task_completed"
    | "task_failed"
    | "task_cancelled"
    | "task_retried"
    | "task_progress"
    | "alert_triggered"
    | "csv_row_processed"
    | "notification_sent"
    | "data_synced";

export interface SpawnTaskOptions {
    name: string;
    taskType: string;
    priority?: number;
    maxRetries?: number;
    payload?: Record<string, unknown>;
    createdBy?: number;
    parentTaskId?: string;
}

// ---------------------------------------------------------------------------
// Spawn helpers
// ---------------------------------------------------------------------------

/**
 * Create a worker task from a CronJob definition.
 * Automatically sets taskCategory = "cron", triggeredBy = "cron", and links the cronJobId.
 * Pass triggeredBy: "system" for self-healing/system upserts to mark them as SYSTEM-triggered.
 */
export async function spawnCronTask(
    cronJobId: string,
    options: SpawnTaskOptions & { triggeredBy?: string }
) {
    const task = await db8.orm.public.WorkerTask.create({
        name: options.name,
        taskType: options.taskType,
        taskCategory: "cron",
        triggeredBy: options.triggeredBy ?? "cron",
        cronJobId,
        priority: options.priority ?? 7, // cron tasks default to higher priority
        maxRetries: options.maxRetries ?? 3,
        payload: (options.payload as never) ?? undefined,
        createdBy: options.createdBy ?? null,
        parentTaskId: options.parentTaskId ?? null,
    });

    await seedTaskMirror(task);
    await logTaskEvent(task.id, "task_created", `Cron task spawned from job ${cronJobId}`, {
        cronJobId,
        taskType: options.taskType,
    });

    // Update the CronJob's lastRun and runCount (cross-instance state stays Prisma)
    await db8.transaction(async (tx) => {
        const job = await tx.orm.public.CronJob.where({ id: cronJobId }).forUpdate().first();
        if (!job) return;
        await tx.orm.public.CronJob.where({ id: cronJobId }).update({
            lastRun: new Date(),
            runCount: job.runCount + 1,
        });
    });

    logger.info({ msg: "Cron task spawned", taskId: task.id, cronJobId, taskType: task.taskType });
    return task;
}

/**
 * Create a background worker task for long-running operations (CSV ingest, historical sync, etc.)
 * Sets taskCategory = "async", triggeredBy = "upload" (or custom).
 */
export async function spawnAsyncTask(
    options: SpawnTaskOptions & { triggeredBy?: string }
) {
    const task = await db8.orm.public.WorkerTask.create({
        name: options.name,
        taskType: options.taskType,
        taskCategory: "async",
        triggeredBy: options.triggeredBy ?? "upload",
        priority: options.priority ?? 5,
        maxRetries: options.maxRetries ?? 3,
        payload: (options.payload as never) ?? undefined,
        createdBy: options.createdBy ?? null,
        parentTaskId: options.parentTaskId ?? null,
    });

    await seedTaskMirror(task);
    wakeWorkerEngine();
    await logTaskEvent(task.id, "task_created", `Async task created: ${options.name}`, {
        taskType: options.taskType,
        triggeredBy: options.triggeredBy ?? "upload",
    });

    logger.info({ msg: "Async task spawned", taskId: task.id, taskType: task.taskType });
    return task;
}

/**
 * Create an admin-initiated regular task (password reset, notification, maintenance, etc.)
 * Sets taskCategory = "regular", triggeredBy = "admin".
 */
export async function spawnRegularTask(
    options: SpawnTaskOptions & { triggeredBy?: string }
) {
    const task = await db8.orm.public.WorkerTask.create({
        name: options.name,
        taskType: options.taskType,
        taskCategory: "regular",
        triggeredBy: options.triggeredBy ?? "admin",
        priority: options.priority ?? 5,
        maxRetries: options.maxRetries ?? 3,
        payload: (options.payload as never) ?? undefined,
        createdBy: options.createdBy ?? null,
        parentTaskId: options.parentTaskId ?? null,
    });

    await seedTaskMirror(task);
    wakeWorkerEngine();
    await logTaskEvent(task.id, "task_created", `Regular task created: ${options.name}`, {
        taskType: options.taskType,
        triggeredBy: options.triggeredBy ?? "admin",
    });

    logger.info({ msg: "Regular task spawned", taskId: task.id, taskType: task.taskType });
    return task;
}

// ---------------------------------------------------------------------------
// Event logging
// ---------------------------------------------------------------------------

/**
 * Write a granular event entry to the TaskEvent table.
 */
export async function logTaskEvent(
    taskId: string,
    eventType: TaskEventType,
    message?: string,
    metadata?: Record<string, unknown>
) {
    try {
        await db8.orm.public.TaskEvent.create({
            taskId,
            eventType,
            message: message ?? null,
            metadata: (metadata as never) ?? undefined,
        });
    } catch (error) {
        // Don't let event logging failures break the task flow
        logger.warn({ msg: "Failed to log task event", taskId, eventType, error });
    }
}

// ---------------------------------------------------------------------------
// Read helpers
// ---------------------------------------------------------------------------

/**
 * Fetch a single task with its full event timeline and linked CronJob info.
 */
export async function getTaskWithEvents(taskId: string) {
    return db8.orm.public.WorkerTask
        .include("events", (events) => events.orderBy((e) => e.createdAt.asc()))
        .first({ id: taskId });
}

/**
 * Aggregated stats by category and status for the dashboard summary cards.
 */
export async function getTaskStats() {
    const [byCategory, byCategoryStatus, cronJobs] = await Promise.all([
        db8.orm.public.WorkerTask.groupBy("taskCategory").aggregate((a) => ({ n: a.count() })),
        db8.orm.public.WorkerTask.groupBy("taskCategory", "status").aggregate((a) => ({ n: a.count() })),
        db8.orm.public.CronJob.where({ isActive: true }).aggregate((a) => ({ n: a.count() })),
    ]);

    // Build a structured stats object
    const categories = ["cron", "async", "regular"] as const;
    const stats: Record<string, { total: number; pending: number; running: number; completed: number; failed: number }> = {};

    for (const cat of categories) {
        stats[cat] = { total: 0, pending: 0, running: 0, completed: 0, failed: 0 };
        const catRow = byCategory.find((r) => r.taskCategory === cat);
        if (catRow) stats[cat].total = catRow.n;

        for (const row of byCategoryStatus) {
            if (row.taskCategory === cat && row.status in stats[cat]) {
                (stats[cat] as Record<string, number>)[row.status] = row.n;
            }
        }
    }

    return { stats, activeCronJobs: cronJobs.n };
}
