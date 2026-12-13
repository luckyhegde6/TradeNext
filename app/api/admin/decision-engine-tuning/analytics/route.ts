// app/api/admin/decision-engine-tuning/analytics/route.ts
// Spec 54 T4: scoped cards + IST-day series for the tuning page.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { getScopeCards, getSeries } from "@/lib/services/decision-engine-tuning/metrics";
import type { AnalyticsResponse } from "@/lib/services/decision-engine-tuning/types";

export const runtime = "nodejs";

const querySchema = z.object({
  scope: z.enum(["daily", "swing"]),
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export async function GET(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const params = new URL(req.url).searchParams;
  const parsed = querySchema.safeParse({
    scope: params.get("scope") ?? undefined,
    days: params.get("days") ?? undefined,
  });
  if (!parsed.success) {
    logger.warn({ msg: "Decision tuning analytics: invalid query" });
    return NextResponse.json({ success: false, error: "Invalid query parameters" }, { status: 400 });
  }

  try {
    const { scope, days } = parsed.data;
    const [cards, series] = await Promise.all([getScopeCards(scope), getSeries(scope, days)]);
    const data: AnalyticsResponse = { scope, cards, ...series };
    return NextResponse.json({ success: true, data });
  } catch (error) {
    logger.error({
      msg: "Decision tuning analytics failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
  }
}
