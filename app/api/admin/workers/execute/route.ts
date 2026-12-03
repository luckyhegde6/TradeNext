// app/api/admin/workers/execute/route.ts
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";
import { z } from "zod";

export const runtime = "nodejs";

/**
 * SRE hardening: this standalone external-worker API previously had NO auth —
 * anyone could claim a pending task (`GET`) or mark it completed/failed and
 * requeue it (`PUT`) on a public site. It sits under `/api/admin`; require an
 * admin session (matches sibling `/api/admin/workers/*` routes). NOTE: this
 * uses admin session, not a machine `WORKER_DISPATCH_SECRET`; a true external
 * worker would need the Spec 42 machine-secret path. No schema change.
 */
async function requireAdmin(): Promise<boolean> {
  const session = await auth();
  return !!session && session.user.role === "admin";
}

// GET - Worker picks up next available task
export async function GET(req: Request) {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const workerId = searchParams.get("workerId");

    if (!workerId) {
      return NextResponse.json({ error: "Missing workerId" }, { status: 400 });
    }

    // Find next pending task (highest priority first)
    const task = await prisma.workerTask.findFirst({
      where: {
        status: "pending",
      },
      orderBy: [
        { priority: "desc" },
        { createdAt: "asc" },
      ],
    });

    if (!task) {
      return NextResponse.json({ task: null, message: "No tasks available" });
    }

    // SRE hardening: ATOMIC claim. Was `prisma.workerTask.update({where:{id}})`
    // which is NOT a compare-and-swap — two concurrent callers could both claim
    // the same pending task (double execution). `updateMany({id, status:
    // "pending"})` lets exactly one caller win; losers get count=0. Matches
    // `pollAndExecute`. (Still see flagged note: this route has no auth.)
    const claim = await prisma.workerTask.updateMany({
      where: { id: task.id, status: "pending" },
      data: {
        status: "running",
        assignedTo: workerId,
        startedAt: new Date(),
      },
    });

    if (claim.count === 0) {
      return NextResponse.json({ task: null, message: "Task already claimed" });
    }

    const updatedTask = await prisma.workerTask.findUnique({ where: { id: task.id } });

    logger.info({ msg: "Task assigned to worker", taskId: task.id, workerId });

    return NextResponse.json({ task: updatedTask });
  } catch (error) {
    logger.error({ msg: "Failed to get task", error });
    return NextResponse.json({ error: "Failed to get task" }, { status: 500 });
  }
}

// SRE hardening: constrain worker-reported status to the terminal set; reject
// arbitrary values (was passing `status` straight through to the DB).
const putCompletionSchema = z.object({
  taskId: z.string().min(1),
  status: z.enum(["completed", "failed"]),
  result: z.unknown().optional(),
  error: z.string().optional(),
});

// PUT - Worker completes or fails a task
export async function PUT(req: Request) {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { taskId, status, result, error } = putCompletionSchema.parse(await req.json());

    const updateData: Record<string, unknown> = {
      status,
    };

    if (status === "completed") {
      updateData.completedAt = new Date();
      updateData.result = result;
    } else if (status === "failed") {
      updateData.completedAt = new Date();
      updateData.error = error;
      
      // Check if we should retry
      const task = await prisma.workerTask.findUnique({ where: { id: taskId } });
      if (task && task.retryCount < task.maxRetries) {
        updateData.status = "pending";
        updateData.retryCount = { increment: 1 };
        updateData.assignedTo = null;
        updateData.startedAt = null;
      }
    }

    const updatedTask = await prisma.workerTask.update({
      where: { id: taskId },
      data: updateData,
    });

    logger.info({ msg: "Task updated", taskId, status });

    return NextResponse.json({ task: updatedTask });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation error", details: error.issues }, { status: 400 });
    }
    logger.error({ msg: "Failed to update task", error });
    return NextResponse.json({ error: "Failed to update task" }, { status: 500 });
  }
}
