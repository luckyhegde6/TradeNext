// app/api/admin/decision-engine-tuning/config/route.ts
// Spec 50 GET config: read-only param inventory + persisted version + flag.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { getParamInventory } from "@/lib/services/decision-engine-tuning/paramInventory";
import { isTuningEnabled, readTuningConfig } from "@/lib/services/decision-engine-tuning/persistence";
import { TUNING_MAX_PARAM_SETS } from "@/lib/services/decision-engine-tuning/types";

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
    const config = await readTuningConfig(scope);
    // Surface the scope's persisted value as the parameter's current value.
    const params = getParamInventory(scope).map((param) => {
      const stored = config?.values[param.key];
      return stored === undefined ? param : { ...param, current: stored };
    });
    // Bounded version history for the requested scope (rollback dropdown).
    const history = Object.values(config?.paramSets ?? {})
      .filter((set) => Number.isFinite(set?.version))
      .sort((a, b) => b.version - a.version)
      .slice(0, TUNING_MAX_PARAM_SETS)
      .map((set) => ({
        id: set.id,
        version: set.version,
        createdAt: set.createdAt,
        status: set.status,
        reason: set.reason,
      }));
    return NextResponse.json({
      success: true,
      data: {
        version: config?.version ?? 0,
        paramSetId: config?.currentParamSetId ?? null,
        params,
        scope: scope ?? "daily",
        featureFlag: isTuningEnabled() ? "enabled" : "disabled",
        history,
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
