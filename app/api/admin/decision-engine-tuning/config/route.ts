// app/api/admin/decision-engine-tuning/config/route.ts
// Spec 50 GET config: read-only param inventory + persisted version + flag.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { getParamInventory } from "@/lib/services/decision-engine-tuning/paramInventory";
import { isTuningEnabled, readTuningConfig } from "@/lib/services/decision-engine-tuning/persistence";

export const runtime = "nodejs";

const scopeSchema = z.enum(["daily", "swing"]);

export async function GET(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const rawScope = new URL(req.url).searchParams.get("scope") ?? undefined;
  const parsed = scopeSchema.optional().safeParse(rawScope);
  if (!parsed.success) {
    logger.warn({ msg: "Decision tuning config: invalid scope", scope: rawScope });
    return NextResponse.json({ success: false, error: "Invalid query parameters" }, { status: 400 });
  }
  const scope = parsed.data;

  try {
    const config = await readTuningConfig();
    return NextResponse.json({
      success: true,
      data: {
        version: config?.version ?? 0,
        paramSetId: config?.currentParamSetId ?? null,
        params: getParamInventory(scope),
        scope: scope ?? null,
        featureFlag: isTuningEnabled() ? "enabled" : "disabled",
      },
    });
  } catch (error) {
    logger.error({
      msg: "Decision tuning config read failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
  }
}
