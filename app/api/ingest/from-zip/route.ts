// app/api/ingest/from-zip/route.ts
import { NextResponse } from "next/server";
import { spawn } from "child_process";
import path from "path";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
    const guard = await requireAdmin();
    if (!guard.ok) return guard.response;

    const body = await req.json();
    const zipPath = body?.zipPath;
    if (typeof zipPath !== "string" || !zipPath.trim()) {
        return NextResponse.json({ error: "Invalid zip path" }, { status: 400 });
    }

    // Confine the caller-supplied path to the admin upload root (same dir the
    // upload route writes into). Symlinks are not resolved here (the file may
    // not exist yet); this is best-effort lexical confinement.
    const uploadRoot = path.resolve(process.cwd(), "dailyUploads/zip");
    const resolvedZipPath = path.resolve(uploadRoot, zipPath);
    const relative = path.relative(uploadRoot, resolvedZipPath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
        return NextResponse.json({ error: "Invalid zip path" }, { status: 400 });
    }

    // simple spawn to run the script detached (so request doesn't time out)
    const node = process.execPath;
    const script = path.resolve(process.cwd(), "scripts/ingest_nse_zip.ts");

    // spawn ts-node, but better to spawn compiled JS in production
    const child = spawn(node, ["-r", "ts-node/register", script, resolvedZipPath], {
        detached: true,
        stdio: "ignore",
    });
    child.unref();

    return NextResponse.json({ status: "started" });
}
