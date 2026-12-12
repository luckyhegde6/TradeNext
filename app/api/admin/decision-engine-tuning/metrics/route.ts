// app/api/admin/decision-engine-tuning/metrics/route.ts
// Spec 50 GET metrics: read-only Daily/Swing aggregates; honest INSUFFICIENT DATA.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { computePerformanceMetrics } from "@/lib/services/decision-engine-tuning/metrics";

export const runtime = "nodejs";

const querySchema = z.object({
  scope: z.enum(["daily", "swing"]),
  paramSetId: z.string().min(1).optional(),
});

export async function GET(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const params = new URL(req.url).searchParams;
  const parsed = querySchema.safeParse({
    scope: params.get("scope") ?? undefined,
    paramSetId: params.get("paramSetId") ?? undefined,
  });
  if (!parsed.success) {
    logger.warn({ msg: "Decision tuning metrics: invalid query" });
    return NextResponse.json({ success: false, error: "Invalid query parameters" }, { status: 400 });
  }

  try {
    const data = await computePerformanceMetrics(parsed.data.scope, parsed.data.paramSetId);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    logger.error({
      msg: "Decision tuning metrics failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
  }
}
