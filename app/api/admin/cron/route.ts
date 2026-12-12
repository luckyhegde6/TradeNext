// app/api/admin/cron/route.ts
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";
import { z } from "zod";
import { calculateNextRun } from "@/lib/cron-parser";
import { isDbUnavailableError } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";

export const runtime = "nodejs";

// Spec 51 Q5 (baseline): trust the SQLite control mirror only while fresh.
// PROPOSED max age; isControlMirrorFresh exposes a boolean, so age is unknown.
const CONTROL_TTL_MS = 5 * 60_000;
const PRISMA_HEADERS = { "X-Data-Source": "prisma" } as const;
const MIRROR_HEADERS = { "X-Data-Source": "mirror", "X-Data-Age-Ms": "0" } as const;

// Cron job validation schema
const cronJobSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  taskType: z.enum([
    "stock_sync", "corp_actions", "alert_check", "screener", "recommendations", "market_data",
    "corp_actions_fetch", "events_fetch", "news_fetch", "market_data_fetch", "announcement_fetch", "screener_sync",
    // v3.11.0: system cron task types (previously only creatable by code —
    // the in-process daemon makes every system job admin-manageable).
    "recommendation_performance", "ai_connection_test", "historical_price_sync",
    // v3.14.1: IPO analysis pre-warm + cleanup
    "ipo_analysis_prewarm", "ipo_analysis_cleanup"
  ]),
  cronExpression: z.string().min(9), // Minimum cron expression
  isActive: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

// GET - List all cron jobs
export async function GET(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const isActive = searchParams.get("isActive");
    const taskType = searchParams.get("taskType");

    let query = prisma.orm.public.CronJob;
    if (isActive !== null) query = query.where({ isActive: isActive === "true" });
    if (taskType) query = query.where({ taskType });

    const cronJobs = await query.orderBy((c) => c.createdAt.desc()).all();

    return NextResponse.json(cronJobs, { headers: PRISMA_HEADERS });
  } catch (error) {
    // Spec 51 Q5 (baseline): DB unavailable → serve the SQLite control mirror
    // only when it is fresh; a stale/empty mirror keeps the 500 (no false zeros).
    if (isDbUnavailableError(error)) {
      const sqlite = getSqliteFallback();
      if (sqlite?.isReady() && sqlite.isControlMirrorFresh("cron_job", CONTROL_TTL_MS)) {
        const { searchParams } = new URL(req.url);
        const isActive = searchParams.get("isActive");
        const taskType = searchParams.get("taskType");
        let rows = sqlite.getCronJobs();
        if (isActive !== null) rows = rows.filter((r) => Boolean(r.is_active) === (isActive === "true"));
        if (taskType) rows = rows.filter((r) => r.task_type === taskType);
        logger.warn({ msg: "Cron jobs: DB unavailable — serving SQLite mirror", source: "mirror", ageMs: 0 });
        return NextResponse.json(rows, { headers: MIRROR_HEADERS });
      }
    }
    logger.error({ msg: "Failed to fetch cron jobs", error });
    return NextResponse.json({ error: "Failed to fetch cron jobs" }, { status: 500 });
  }
}

// POST - Create a new cron job
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const validated = cronJobSchema.parse(body);

    // Calculate next run time
    const nextRun = calculateNextRun(validated.cronExpression);


    const configData = validated.config as any;

    const cronJob = await prisma.orm.public.CronJob.create({
      name: validated.name,
      description: validated.description || null,
      taskType: validated.taskType,
      cronExpression: validated.cronExpression,
      isActive: validated.isActive ?? true,
      config: configData || undefined,
      nextRun,
      createdBy: session.user.id ? parseInt(session.user.id) : null,
    });

    logger.info({ msg: "Cron job created", cronJobId: cronJob.id, taskType: cronJob.taskType });
    return NextResponse.json(cronJob, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation error", details: error.issues }, { status: 400 });
    }
    logger.error({ msg: "Failed to create cron job", error });
    return NextResponse.json({ error: "Failed to create cron job" }, { status: 500 });
  }
}

// PUT - Update a cron job
export async function PUT(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing cron job ID" }, { status: 400 });
    }

    const body = await req.json();
    const validated = cronJobSchema.partial().parse(body);

    // Build update data
    const dataToUpdate: Record<string, unknown> = {};
    if (validated.name !== undefined) dataToUpdate.name = validated.name;
    if (validated.description !== undefined) dataToUpdate.description = validated.description || null;
    if (validated.taskType !== undefined) dataToUpdate.taskType = validated.taskType;
    if (validated.cronExpression !== undefined) {
      dataToUpdate.cronExpression = validated.cronExpression;
      dataToUpdate.nextRun = calculateNextRun(validated.cronExpression);
    }
    if (validated.isActive !== undefined) dataToUpdate.isActive = validated.isActive;
    if (validated.config !== undefined) dataToUpdate.config = validated.config as never;

    const cronJob = await prisma.orm.public.CronJob.where({ id }).update(dataToUpdate);
    if (!cronJob) {
      return NextResponse.json({ error: "Failed to update cron job" }, { status: 500 });
    }

    logger.info({ msg: "Cron job updated", cronJobId: cronJob.id });
    return NextResponse.json(cronJob);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation error", details: error.issues }, { status: 400 });
    }
    logger.error({ msg: "Failed to update cron job", error });
    return NextResponse.json({ error: "Failed to update cron job" }, { status: 500 });
  }
}

// DELETE - Delete a cron job
export async function DELETE(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing cron job ID" }, { status: 400 });
    }

    await prisma.orm.public.CronJob.where({ id }).delete();

    logger.info({ msg: "Cron job deleted", cronJobId: id });
    return NextResponse.json({ success: true });
  } catch (error) {
    logger.error({ msg: "Failed to delete cron job", error });
    return NextResponse.json({ error: "Failed to delete cron job" }, { status: 500 });
  }
}

// calculateNextRun is imported from "@/lib/cron-parser" (shared, testable,
// supports weekday ranges like "0 16 * * 1-5" = Mon-Fri at 16:00).
