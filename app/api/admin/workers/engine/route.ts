// app/api/admin/workers/engine/route.ts
import { NextResponse } from "next/server";
import { startWorker, stopWorkerEngine, isWorkerRunning } from "@/lib/services/worker/worker-engine";
import { startCronDaemon, stopCronDaemon, getCronDaemonStatus } from "@/lib/services/worker/cron-daemon";
import { LEADER_SELF } from "@/lib/services/leader";
import logger from "@/lib/logger";
import { auth } from "@/lib/auth";

export async function POST(req: Request) {
    try {
        const session = await auth();
        if (!session || session.user?.role !== "admin") {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { action } = await req.json();

        if (action === "start") {
            const leader = await import("@/lib/services/leader");
            // C (durability hardening): fail-closed leadership on worker/cron.
            const workerLeader = await leader.acquireLeaderLock("worker", { failOpen: false });
            if (workerLeader) {
                startWorker(30_000); // v3.20.1: 30s polling (was 5s)
            }
            const cronLeader = await leader.acquireLeaderLock("cron-daemon", { failOpen: false });
            if (cronLeader) {
                // v3.20.1: Legacy scheduler removed — cron daemon handles scheduling
                await startCronDaemon(); // v3.11.0: node-cron scheduler daemon
            }
            logger.info({ msg: "Background services start evaluated via API", workerLeader, cronLeader });
            return NextResponse.json({
                success: true,
                message: workerLeader || cronLeader ? "Services started (leader gate)" : "Another instance is the active leader — standing by",
                workerLeader,
                cronLeader,
            });
        } else if (action === "stop") {
            stopWorkerEngine();
            stopCronDaemon(); // v3.11.0
            logger.info({ msg: "Background services stopped via API" });
            return NextResponse.json({ success: true, message: "Services stopped" });
        }

        return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    } catch (error) {
        logger.error({ msg: "Engine control error", error });
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

export async function GET() {
    try {
        // Auth first: no side effects for unauthenticated callers.
        const session = await auth();
        if (!session || session.user?.role !== "admin") {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        // Report the live process state, not a "did we ever try to start" flag.
        // Boot-time startup lives in instrumentation.ts; admins can still
        // start/stop explicitly via POST.
        return NextResponse.json({
            isRunning: isWorkerRunning(),
            cronDaemon: getCronDaemonStatus(),
            workerId: process.pid,
            instanceId: LEADER_SELF
        });
    } catch (error) {
        logger.error({ msg: "Engine status error", error });
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
