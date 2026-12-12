// app/api/admin/cron/daemon/route.ts
// Cron daemon liveness for the admin Cron tab (v3.11.0).
// The daemon runs in-process (see instrumentation.ts); this endpoint reports
// whether it is running on THIS server instance, how many jobs are registered
// on the node-cron scheduler, and the last heartbeat age.
//
// Dev caveat: Turbopack dev may bundle cron-daemon.ts separately for the
// instrumentation entry vs this route, so the in-memory module state here can
// read as "not running" even though the real daemon (same daemonId) is alive
// and heartbeating in the instrumentation context. We therefore cross-check
// the persisted worker_status heartbeat rows — the daemon's own row AND the
// shared leader-cron-daemon row (v3.37.0, issue #119 Fix 5) — in `next start`
// (single server bundle) both agree.
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import {
  getCronDaemonStatus,
  isDaemonHeartbeatFresh,
  DAEMON_ID,
} from "@/lib/services/worker/cron-daemon";
import { leaderWorkerId, LEADER_STALENESS_MS } from "@/lib/services/leader";
import logger from "@/lib/logger";
import { isDbUnavailableError } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";

export const runtime = "nodejs";

// Spec 51 Q5 (baseline): trust the SQLite control mirror only while fresh.
// PROPOSED max age; isControlMirrorFresh exposes a boolean, so age is unknown.
const CONTROL_TTL_MS = 5 * 60_000;

export async function GET() {
  try {
    const session = await auth();
    if (!session || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const status = getCronDaemonStatus();
    let dbError: unknown = null;
    let source: "prisma" | "mirror" = "prisma";
    let heartbeat: { lastHeartbeat: Date } | null = null;
    let leaderRow: { lastHeartbeat: Date } | null = null;
    const [ownRow, cronLeaderRow] = await Promise.all([
      prisma.orm.public.WorkerStatus
        .first({ workerId: DAEMON_ID })
        .catch((e) => { dbError = e; return null; }),
      // v3.37.0 (issue #119 Fix 5): the in-process daemon ALSO refreshes the
      // shared leader-cron-daemon row (watchLeaderRole heartbeats it every
      // LEADER_HEARTBEAT_MS), so even in a split module graph the leader row
      // proves the scheduler is alive on SOME instance of this server.
      prisma.orm.public.WorkerStatus
        .first({ workerId: leaderWorkerId("cron-daemon") })
        .catch((e) => { dbError = e; return null; }),
    ]);
    heartbeat = ownRow;
    leaderRow = cronLeaderRow;
    // Spec 51 Q5 (baseline): DB unavailable → trust the SQLite control mirror
    // only while fresh. A stale/empty mirror is not presented as truth.
    if (dbError && isDbUnavailableError(dbError)) {
      const sqlite = getSqliteFallback();
      if (!sqlite?.isReady() || !sqlite.isControlMirrorFresh("worker_status", CONTROL_TTL_MS)) {
        logger.error({ msg: "Failed to read cron daemon status", error: dbError });
        return NextResponse.json({ error: "Failed to read daemon status" }, { status: 500 });
      }
      const rows = sqlite.getWorkerStatuses();
      const toRow = (id: string) => {
        const row = rows.find((r) => String(r.workerId ?? r.worker_id) === id);
        const raw = row?.lastHeartbeat ?? row?.last_heartbeat;
        const lastHeartbeat = raw ? new Date(String(raw)) : null;
        return lastHeartbeat && !Number.isNaN(lastHeartbeat.getTime()) ? { lastHeartbeat } : null;
      };
      heartbeat = toRow(DAEMON_ID);
      leaderRow = toRow(leaderWorkerId("cron-daemon"));
      source = "mirror";
      logger.warn({ msg: "Cron daemon: DB unavailable — serving SQLite mirror", source, ageMs: 0 });
    }
    const lastHeartbeatAt =
      [status.lastHeartbeatAt, heartbeat?.lastHeartbeat, leaderRow?.lastHeartbeat]
        .filter((d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()))
        .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const leaderFresh =
      leaderRow?.lastHeartbeat != null &&
      Date.now() - leaderRow.lastHeartbeat.getTime() < LEADER_STALENESS_MS;
    const running = status.running || isDaemonHeartbeatFresh(lastHeartbeatAt) || leaderFresh;
    return NextResponse.json(
      {
        ...status,
        running,
        lastHeartbeatAt,
        lastHeartbeatAgeMs: lastHeartbeatAt ? Date.now() - lastHeartbeatAt.getTime() : null,
        // Object contract: optional provenance fields (array routes use headers).
        ...(source === "mirror" ? { source, ageMs: 0 } : {}),
      },
      { headers: { "X-Data-Source": source } },
    );
  } catch (error) {
    logger.error({ msg: "Failed to read cron daemon status", error });
    return NextResponse.json({ error: "Failed to read daemon status" }, { status: 500 });
  }
}
