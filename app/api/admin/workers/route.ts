// app/api/admin/workers/route.ts
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";
import { z } from "zod";
import {
  spawnCronTask,
  spawnAsyncTask,
  spawnRegularTask,
  getTaskWithEvents,
  getTaskStats,
} from "@/lib/services/worker/task-orchestrator";
import { executeTask } from "@/lib/services/worker/worker-service";
import { recordCronRun, RECOMMENDATION_CRON_NAME, RECOMMENDATION_PERFORMANCE_CRON_NAME } from "@/lib/services/recommendationCronService";
import { isDbUnavailableError } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";

export const runtime = "nodejs";

// Spec 51 Q5 (baseline): trust the SQLite control mirror only while fresh.
// PROPOSED max age; isControlMirrorFresh exposes a boolean, so age is unknown.
const CONTROL_TTL_MS = 5 * 60_000;
const PRISMA_HEADERS = { "X-Data-Source": "prisma" } as const;
const MIRROR_HEADERS = { "X-Data-Source": "mirror", "X-Data-Age-Ms": "0" } as const;

/** SQLite mirror rows are snake_case; the Prisma success shape is camelCase. */
const camelizeRow = (row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]),
  );

// Worker task validation schema
const workerTaskSchema = z.object({
  name: z.string().min(1),
  taskType: z.enum([
    // Cron types
    "alert_check", "screener", "recommendations", "data_sync", "stock_sync", "corp_actions", "market_data",
    "corp_actions_fetch", "events_fetch", "news_fetch", "market_data_fetch", "announcement_fetch", "screener_sync",
    // Async types
    "csv_processing", "historical_sync",
    // Regular types
    "cleanup", "password_reset", "notification_broadcast", "announcement_mgmt", "user_query", "maintenance", "deploy_prep",
    // F-Score types
    "fscore_calc", "fscore_batch", "fscore_single",
    // v3.14.1: IPO analysis pre-warm + cleanup
    "ipo_analysis_prewarm", "ipo_analysis_cleanup",
  ]),
  taskCategory: z.enum(["cron", "async", "regular"]).optional(),
  priority: z.number().min(1).max(10).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  maxRetries: z.number().min(0).max(10).optional(),
  cronJobId: z.string().optional(),
  parentTaskId: z.string().optional(),
  triggeredBy: z.string().optional(),
});

// Action schema for task management
const taskActionSchema = z.object({
  action: z.enum(["runNow", "cancel", "retry", "delete"]),
  taskId: z.string().min(1),
});

/**
 * Best-effort ledger update for manually re-run recommendation tasks.
 * Only tasks WITHOUT a cronJobId are recorded here — tasks spawned via
 * spawnCronTask (cronJobId set) are already counted at spawn time, so
 * recording again would double-count. Scheduled runs (in-process cron
 * daemon, v3.11.0) are outcome-recorded by worker-service's
 * recordSystemRunOutcome; this route covers the admin "Run Now"/"Retry"
 * path (spawnRegularTask → PATCH runNow/retry → executeTask).
 */
async function recordManualRunLedger(task: { taskType: string; cronJobId: string | null }, result: { success: boolean }) {
  if (task.cronJobId) return; // already counted at spawn
  const jobName =
    task.taskType === "recommendations"
      ? RECOMMENDATION_CRON_NAME
      : task.taskType === "recommendation_performance"
        ? RECOMMENDATION_PERFORMANCE_CRON_NAME
        : null;
  if (!jobName) return;
  try {
    await recordCronRun(jobName, result.success);
  } catch (error) {
    logger.warn({ msg: "Failed to record manual run in cron ledger (non-fatal)", taskType: task.taskType, error });
  }
}

// GET - List worker tasks
export async function GET(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");
    const taskType = searchParams.get("taskType");
    const taskCategory = searchParams.get("taskCategory");
    const taskId = searchParams.get("taskId");
    const limit = parseInt(searchParams.get("limit") || "50");

    // If requesting a specific task with events
    if (taskId) {
      const task = await getTaskWithEvents(taskId);
      if (!task) {
        return NextResponse.json({ error: "Task not found" }, { status: 404 });
      }
      return NextResponse.json({ task });
    }

    let query = prisma.orm.public.WorkerTask;
    if (status) query = query.where({ status });
    if (taskType) query = query.where({ taskType });
    if (taskCategory) query = query.where({ taskCategory });

    const tasks = await query
      .orderBy((t) => t.createdAt.desc())
      .limit(limit)
      .all();

    // Get stats from orchestrator
    const taskStats = await getTaskStats();

    // Get queue stats by category
    const statsByCategory = (
      await prisma.orm.public.WorkerTask
        .groupBy("taskCategory", "status")
        .aggregate((a) => ({ n: a.count() }))
    ).map((g) => ({ taskCategory: g.taskCategory, status: g.status, _count: g.n }));

    // Get overall stats
    const stats = (
      await prisma.orm.public.WorkerTask
        .groupBy("status")
        .aggregate((a) => ({ n: a.count() }))
    ).map((g) => ({ status: g.status, _count: g.n }));

    return NextResponse.json({ tasks, stats, statsByCategory, taskStats }, { headers: PRISMA_HEADERS });
  } catch (error) {
    // Spec 51 Q5 (baseline): DB unavailable → serve the SQLite control mirror
    // only when fresh. Stats are recomputed from the mirrored tasks; taskStats
    // needs the orchestrator (Prisma) so it is null, never fabricated.
    if (isDbUnavailableError(error)) {
      const sqlite = getSqliteFallback();
      if (sqlite?.isReady() && sqlite.isControlMirrorFresh("worker_task", CONTROL_TTL_MS)) {
        const rawLimit = parseInt(new URL(req.url).searchParams.get("limit") || "50", 10);
        const tasks = sqlite
          .getWorkerTasks(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50)
          .map(camelizeRow);
        const count = (key: (t: Record<string, unknown>) => string): Array<[string, number]> => {
          const m = new Map<string, number>();
          for (const t of tasks) m.set(key(t), (m.get(key(t)) ?? 0) + 1);
          return [...m];
        };
        const stats = count((t) => String(t.status ?? "unknown")).map(([status, n]) => ({ status, _count: n }));
        const statsByCategory = count((t) => `${t.taskCategory ?? "unknown"}|${t.status ?? "unknown"}`).map(
          ([k, n]) => {
            const [taskCategory, status] = k.split("|");
            return { taskCategory, status, _count: n };
          },
        );
        logger.warn({ msg: "Worker tasks: DB unavailable — serving SQLite mirror", source: "mirror", ageMs: 0 });
        return NextResponse.json(
          { tasks, stats, statsByCategory, taskStats: null },
          { headers: MIRROR_HEADERS },
        );
      }
    }
    logger.error({ msg: "Failed to fetch worker tasks", error });
    return NextResponse.json({ error: "Failed to fetch worker tasks" }, { status: 500 });
  }
}

// POST - Create a new worker task via orchestrator
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const validated = workerTaskSchema.parse(body);
    const createdBy = session.user.id ? parseInt(session.user.id) : undefined;
    const category = validated.taskCategory ?? "regular";

    let task;

    switch (category) {
      case "cron":
        if (!validated.cronJobId) {
          return NextResponse.json({ error: "cronJobId required for cron tasks" }, { status: 400 });
        }
        task = await spawnCronTask(validated.cronJobId, {
          name: validated.name,
          taskType: validated.taskType,
          priority: validated.priority,
          maxRetries: validated.maxRetries,
          payload: validated.payload,
          createdBy,
          parentTaskId: validated.parentTaskId,
        });
        break;

      case "async":
        task = await spawnAsyncTask({
          name: validated.name,
          taskType: validated.taskType,
          priority: validated.priority,
          maxRetries: validated.maxRetries,
          payload: validated.payload,
          createdBy,
          parentTaskId: validated.parentTaskId,
          triggeredBy: validated.triggeredBy,
        });
        break;

      default:
        task = await spawnRegularTask({
          name: validated.name,
          taskType: validated.taskType,
          priority: validated.priority,
          maxRetries: validated.maxRetries,
          payload: validated.payload,
          createdBy,
          parentTaskId: validated.parentTaskId,
          triggeredBy: validated.triggeredBy,
        });
        break;
    }

    logger.info({ msg: "Worker task created via orchestrator", taskId: task.id, taskType: task.taskType, taskCategory: task.taskCategory });
    return NextResponse.json(task, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation error", details: error.issues }, { status: 400 });
    }
    logger.error({ msg: "Failed to create worker task", error });
    return NextResponse.json({ error: "Failed to create worker task" }, { status: 500 });
  }
}

// PUT - Update a worker task
export async function PUT(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing task ID" }, { status: 400 });
    }

    const body = await req.json();
    const { status, result, error } = body;

    const updateData: Record<string, unknown> = {};
    if (status) updateData.status = status;
    if (result) updateData.result = result;
    if (error) updateData.error = error;

    // Update timestamps based on status
    if (status === "running" && !body.startedAt) {
      updateData.startedAt = new Date();
    }
    if ((status === "completed" || status === "failed") && !body.completedAt) {
      updateData.completedAt = new Date();
    }

    const task = await prisma.orm.public.WorkerTask.where({ id }).update(updateData);
    if (!task) {
      return NextResponse.json({ error: "Failed to update worker task" }, { status: 500 });
    }

    logger.info({ msg: "Worker task updated", taskId: task.id, status: task.status });
    return NextResponse.json(task);
  } catch (error) {
    logger.error({ msg: "Failed to update worker task", error });
    return NextResponse.json({ error: "Failed to update worker task" }, { status: 500 });
  }
}

// DELETE - Delete a worker task
export async function DELETE(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing task ID" }, { status: 400 });
    }

    await prisma.orm.public.WorkerTask.where({ id }).delete();

    logger.info({ msg: "Worker task deleted", taskId: id });
    return NextResponse.json({ success: true });
  } catch (error) {
    logger.error({ msg: "Failed to delete worker task", error });
    return NextResponse.json({ error: "Failed to delete worker task" }, { status: 500 });
  }
}

// PATCH - Task actions (run now, cancel, retry)
export async function PATCH(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { action, taskId } = taskActionSchema.parse(body);

    // Get the task
    const task = await prisma.orm.public.WorkerTask.first({ id: taskId });

    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    switch (action) {
      case "runNow": {
        // Can only run pending tasks immediately
        if (task.status !== "pending" && task.status !== "failed") {
          return NextResponse.json({ 
            error: `Cannot run task in "${task.status}" status. Only "pending" or "failed" tasks can be run.` 
          }, { status: 400 });
        }

        // Spec 51 Q4 (user decision): ASYNC. Requeue and return; the worker
        // drains it. Never execute inside the HTTP request (Netlify timeout).
        await prisma.orm.public.WorkerTask.where({ id: taskId }).update({
          status: "pending", startedAt: null, completedAt: null, error: null,
        });

        logger.info({ msg: "Worker task requeued by admin", taskId, taskType: task.taskType });
        return NextResponse.json(
          {
            success: true,
            action: "runNow",
            taskId,
            queued: true,
            message: "Task queued. It runs when a worker is available.",
          },
          { status: 202 },
        );
      }

      case "cancel": {
        // Can only cancel pending or running tasks
        if (task.status !== "pending" && task.status !== "running") {
          return NextResponse.json({ 
            error: `Cannot cancel task in "${task.status}" status. Only "pending" or "running" tasks can be cancelled.` 
          }, { status: 400 });
        }

        // Update status to cancelled
        await prisma.orm.public.WorkerTask.where({ id: taskId }).update({
          status: "cancelled",
          completedAt: new Date(),
        });

        logger.info({ msg: "Worker task cancelled by admin", taskId });

        return NextResponse.json({ 
          success: true, 
          action: "cancel",
          taskId 
        });
      }

      case "retry": {
        // Can only retry failed tasks
        if (task.status !== "failed") {
          return NextResponse.json({ 
            error: `Cannot retry task in "${task.status}" status. Only "failed" tasks can be retried.` 
          }, { status: 400 });
        }

        // Update status to pending
        await prisma.orm.public.WorkerTask.where({ id: taskId }).update({
          status: "pending", startedAt: null, completedAt: null, error: null,
        });

        // Execute the task
        const result = await executeTask(taskId, task.taskType, task.payload as Record<string, unknown>);

        // Record manual recommendation runs into the SYSTEM cron ledger
        await recordManualRunLedger(task, result);

        return NextResponse.json({ 
          success: true, 
          action: "retry",
          taskId,
          result 
        });
      }

      case "delete": {
        await prisma.orm.public.WorkerTask.where({ id: taskId }).delete();
        logger.info({ msg: "Worker task deleted by admin", taskId });
        return NextResponse.json({ success: true, action: "delete", taskId });
      }

      default:
        return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation error", details: error.issues }, { status: 400 });
    }
    logger.error({ msg: "Failed to perform task action", error });
    return NextResponse.json({ error: "Failed to perform task action" }, { status: 500 });
  }
}
