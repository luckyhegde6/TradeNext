// app/api/admin/market-scan/route.ts
// Spec 55 T8: admin market-scan API. GET reads bounded latest slots with
// items; POST is a Zod-validated action union (run_now / add / post).
//
// run_now only ENQUEUES a `market_scan` worker task (the scan is far too slow
// for an HTTP request). Posting is explicit, confirmed and audited.

import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { spawnRegularTask } from "@/lib/services/worker/task-orchestrator";
import { SLOT_NAMES } from "@/lib/services/market-scan/types";
import {
  addScanItemsToRecommendations,
  MarketScanNotFoundError,
  postScanItems,
} from "@/lib/services/market-scan/posting";

export const runtime = "nodejs";

/** Bounded read: newest slots only. */
const SLOT_QUERY_LIMIT = 3;
const MAX_SYMBOLS = 50;

const querySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD").optional(),
  slot: z.enum(SLOT_NAMES).optional(),
});

const symbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9&.-]+$/, "Invalid NSE symbol")
  .transform((s) => s.toUpperCase());

const symbolsSchema = z
  .array(symbolSchema)
  .min(1)
  .max(MAX_SYMBOLS)
  .transform((symbols) => [...new Set(symbols)]);

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("run_now") }),
  z.object({
    action: z.literal("add_to_recommendations"),
    slotId: z.string().trim().min(1),
    symbols: symbolsSchema,
  }),
  z.object({
    action: z.literal("post"),
    slotId: z.string().trim().min(1),
    symbols: symbolsSchema,
    reason: z.string().trim().min(1).max(500),
    confirm: z.literal(true),
  }),
]);

interface AdminSession {
  adminId: number;
  adminEmail?: string;
}

async function requireAdmin(): Promise<{ session: AdminSession } | { response: NextResponse }> {
  const session = await auth();
  if (!session?.user) {
    return { response: NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 }) };
  }
  if (session.user.role !== "admin") {
    return { response: NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 }) };
  }
  return {
    session: {
      adminId: session.user.id ? parseInt(session.user.id) : 0,
      adminEmail: session.user.email ?? undefined,
    },
  };
}

function invalidInput(error: z.ZodError) {
  return NextResponse.json(
    {
      success: false,
      error: "Invalid request",
      details: error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
    },
    { status: 400 },
  );
}

// GET /api/admin/market-scan?date=YYYY-MM-DD&slot=09:30|12:30|15:30
export async function GET(request: Request) {
  const guard = await requireAdmin();
  if ("response" in guard) return guard.response;

  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return invalidInput(parsed.error);

  const filter: { tradingDate?: string; slot?: string } = {};
  if (parsed.data.date) filter.tradingDate = parsed.data.date;
  if (parsed.data.slot) filter.slot = parsed.data.slot;

  try {
    const slots = await db8.orm.public.MarketScanSlot.where(filter)
      .include("items", (items) => items.orderBy((i) => i.category.asc()))
      .orderBy((r) => r.createdAt.desc())
      .limit(SLOT_QUERY_LIMIT)
      .all();
    return NextResponse.json({ success: true, slots });
  } catch (error) {
    logger.error({
      msg: "Admin market scan GET failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Failed to load scan slots" }, { status: 500 });
  }
}

// POST /api/admin/market-scan
export async function POST(request: Request) {
  const guard = await requireAdmin();
  if ("response" in guard) return guard.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) return invalidInput(parsed.error);
  const data = parsed.data;

  try {
    switch (data.action) {
      case "run_now": {
        const task = await spawnRegularTask({
          name: "Market Scan (Admin)",
          taskType: "market_scan",
          triggeredBy: "system",
          priority: 8,
          payload: { source: "admin_manual" },
          createdBy: guard.session.adminId,
        });
        await createAuditLog({
          userId: guard.session.adminId,
          action: "ADMIN_RECOMMENDATION_RUN",
          resource: "market_scan",
          metadata: { action: "run_now", taskId: task.id },
        });
        return NextResponse.json({ queued: true, taskId: task.id }, { status: 202 });
      }

      case "add_to_recommendations": {
        const result = await addScanItemsToRecommendations({
          slotId: data.slotId,
          symbols: data.symbols,
          adminId: guard.session.adminId,
          adminEmail: guard.session.adminEmail,
        });
        return NextResponse.json({ success: true, outcomes: result.outcomes });
      }

      case "post": {
        const result = await postScanItems({
          slotId: data.slotId,
          symbols: data.symbols,
          reason: data.reason,
          adminId: guard.session.adminId,
          adminEmail: guard.session.adminEmail,
        });
        return NextResponse.json({ success: true, ...result });
      }
    }
  } catch (error) {
    if (error instanceof MarketScanNotFoundError) {
      return NextResponse.json({ success: false, error: "Scan slot not found" }, { status: 404 });
    }
    logger.error({
      msg: "Admin market scan action failed",
      action: data.action,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ success: false, error: "Action failed" }, { status: 500 });
  }
}
