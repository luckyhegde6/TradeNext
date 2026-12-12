// app/api/admin/workers/status/route.ts
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";
import { isDbUnavailableError } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";
import { z } from "zod";

export const runtime = "nodejs";

// Spec 51 Q5 (baseline): trust the SQLite control mirror only while fresh.
// PROPOSED max age; isControlMirrorFresh exposes a boolean, so age is unknown.
const CONTROL_TTL_MS = 5 * 60_000;
const PRISMA_HEADERS = { "X-Data-Source": "prisma" } as const;
const MIRROR_HEADERS = { "X-Data-Source": "mirror", "X-Data-Age-Ms": "0" } as const;

// Worker heartbeat validation
const heartbeatSchema = z.object({
  workerId: z.string(),
  workerName: z.string().optional(),
  status: z.enum(["idle", "busy", "offline"]),
  currentTaskId: z.string().optional(),
  cpuUsage: z.number().optional(),
  memoryUsage: z.number().optional(),
});

/** SQLite mirror row (snake_case) → the Prisma `workerStatus` camelCase shape. */
function mapMirrorWorkerStatus(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id ?? null,
    workerId: row.workerId ?? row.worker_id ?? null,
    workerName: row.workerName ?? row.worker_name ?? null,
    status: row.status ?? "offline",
    currentTaskId: row.currentTaskId ?? row.current_task_id ?? null,
    cpuUsage: row.cpuUsage ?? row.cpu_usage ?? null,
    memoryUsage: row.memoryUsage ?? row.memory_usage ?? null,
    lastHeartbeat: row.lastHeartbeat ?? row.last_heartbeat ?? null,
  };
}

/** Drop workers whose heartbeat is older than 5 minutes (ISO string or Date). */
function filterWorkers<T extends { lastHeartbeat?: Date | string | null }>(
  workers: T[],
  includeOffline: boolean,
): T[] {
  if (includeOffline) return workers;
  const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
  return workers.filter((w) => {
    const hb = w.lastHeartbeat;
    const ms = hb instanceof Date ? hb.getTime() : hb ? new Date(String(hb)).getTime() : NaN;
    return Number.isFinite(ms) && ms > fiveMinutesAgo;
  });
}

// POST - Worker heartbeat
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const validated = heartbeatSchema.parse(body);

    const heartbeat = {
      workerName: validated.workerName,
      status: validated.status,
      currentTaskId: validated.currentTaskId,
      cpuUsage: validated.cpuUsage,
      memoryUsage: validated.memoryUsage,
      lastHeartbeat: new Date(),
    };
    // workerId is a unique index (not a unique constraint), so upsert
    // conflictOn cannot target it: update-or-create keeps the same behavior.
    const worker =
      (await prisma.orm.public.WorkerStatus.where({ workerId: validated.workerId }).update(heartbeat)) ??
      (await prisma.orm.public.WorkerStatus.create({ workerId: validated.workerId, ...heartbeat }));

    return NextResponse.json(worker);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation error", details: error.issues }, { status: 400 });
    }
    logger.error({ msg: "Worker heartbeat failed", error });
    return NextResponse.json({ error: "Failed to update worker status" }, { status: 500 });
  }
}

// GET - Get all workers status
export async function GET(req: Request) {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const includeOffline = searchParams.get("includeOffline") === "true";
    // SRE hardening: bound the read. Prod `worker_status` accumulates one row
    // per ephemeral instance/leader; an unbounded findMany + JS filter returned
    // ~1.5k rows/call × ~1.6k calls/day. orderBy lastHeartbeat desc + `take`
    // keeps the freshest workers; `filterWorkers` still applies 5-min liveness.
    // `limit` query param (capped); default 200. No schema change.
    const rawLimit = parseInt(searchParams.get("limit") || "200", 10);
    const take = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 200;

    try {
      const workers = await prisma.orm.public.WorkerStatus
        .orderBy((w) => w.lastHeartbeat.desc())
        .limit(take)
        .all();
      return NextResponse.json(filterWorkers(workers, includeOffline), { headers: PRISMA_HEADERS });
    } catch (error) {
      if (!isDbUnavailableError(error)) throw error;

      // Plan-limit hold / DB outage — serve the SQLite worker_status mirror,
      // but only while it is fresh (Spec 51 Q5 baseline). No mirror at all keeps
      // the legacy empty-array response (BUGS 17); a stale/empty one is not
      // presented as truth.
      const sqlite = getSqliteFallback();
      if (!sqlite) return NextResponse.json([]);
      if (!sqlite.isReady() || !sqlite.isControlMirrorFresh("worker_status", CONTROL_TTL_MS)) throw error;
      const mirrored = sqlite.getWorkerStatuses().map(mapMirrorWorkerStatus);
      logger.warn({ msg: "Workers status: DB unavailable — serving SQLite mirror", source: "mirror", ageMs: 0 });
      return NextResponse.json(filterWorkers(mirrored, includeOffline), { headers: MIRROR_HEADERS });
    }
  } catch (error) {
    logger.error({ msg: "Failed to fetch workers", error });
    return NextResponse.json({ error: "Failed to fetch workers" }, { status: 500 });
  }
}
