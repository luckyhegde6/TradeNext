// app/api/admin/decision-engine-tuning/drilldown/route.ts
// Spec 54 T4: bounded, paginated detail rows behind a card/chart point.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { getDrilldown } from "@/lib/services/decision-engine-tuning/metrics";

export const runtime = "nodejs";

const dateString = z
  .string()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), { message: "Invalid date" });

const querySchema = z.object({
  scope: z.enum(["daily", "swing"]),
  status: z.string().min(1).max(40).optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export async function GET(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const params = new URL(req.url).searchParams;
  const parsed = querySchema.safeParse({
    scope: params.get("scope") ?? undefined,
    status: params.get("status") ?? undefined,
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    limit: params.get("limit") ?? undefined,
    offset: params.get("offset") ?? undefined,
  });
  if (!parsed.success) {
    logger.warn({ msg: "Decision tuning drilldown: invalid query" });
    return NextResponse.json({ success: false, error: "Invalid query parameters" }, { status: 400 });
  }

  const { scope, status, from, to, limit, offset } = parsed.data;
  const fromDate = from ? new Date(from) : undefined;
  const toDate = to ? new Date(to) : undefined;
  if (fromDate && toDate && fromDate > toDate) {
    return NextResponse.json(
      { success: false, error: "Invalid query parameters", violations: [{ field: "from", message: "from must not be after to" }] },
      { status: 400 },
    );
  }

  try {
    const data = await getDrilldown({ scope, status, from: fromDate, to: toDate, limit, offset });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    logger.error({
      msg: "Decision tuning drilldown failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
  }
}
