import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { evaluateAndDeliver } from "@/lib/alerts/alert-engine";

export const runtime = "nodejs";

/**
 * POST /api/alerts/evaluate — trigger evaluation of alert rules
 * Body: { ruleIds?: string[] } (optional — if omitted, evaluates all active rules for user)
 *
 * This can be called:
 * - On page load (as a fallback)
 * - By a cron job / background worker
 * - Manually by the user
 */
export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = parseInt(session.user.id);

    const body = await req.json().catch(() => ({}));
    const { ruleIds } = body;

    logger.info({
      msg: "Alert evaluation triggered",
      userId,
      ruleIds: ruleIds || "all",
    });

    const results = await evaluateAndDeliver(ruleIds || undefined, userId);

    const triggered = results.filter((r) => r.triggered);
    const failed = results.filter((r) => !r.triggered);

    return NextResponse.json({
      evaluated: results.length,
      triggered: triggered.length,
      results,
    });
  } catch (error) {
    logger.error({
      msg: "Alert evaluation failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Alert evaluation failed" },
      { status: 500 }
    );
  }
}

/**
 * GET /api/alerts/evaluate/stats — get alert evaluation stats
 * Returns stats about user's alert rules and events
 */
export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = parseInt(session.user.id);

    const url = new URL(req.url);
    if (url.pathname.endsWith("/stats")) {
      const [totalRules, activeRules, totalEvents, recentEvents] = await Promise.all([
        db8.orm.public.AlertRule.where({ userId }).aggregate((a) => ({ n: a.count() })),
        db8.orm.public.AlertRule.where({ userId, isActive: true }).aggregate((a) => ({ n: a.count() })),
        db8.orm.public.AlertEvent
          .where((e) => e.rule.some({ userId }))
          .aggregate((a) => ({ n: a.count() })),
        db8.orm.public.AlertEvent
          .where((e) => e.rule.some({ userId }))
          .orderBy((e) => e.attemptedAt.desc())
          .limit(10)
          .include("rule", (rule) => rule.select("name"))
          .all(),
      ]);

      return NextResponse.json({
        totalRules: totalRules.n,
        activeRules: activeRules.n,
        totalEvents: totalEvents.n,
        recentEvents,
      });
    }

    return NextResponse.json({ error: "Use POST to evaluate" }, { status: 400 });
  } catch (error) {
    logger.error({
      msg: "Failed to get alert stats",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Failed to get alert stats" },
      { status: 500 }
    );
  }
}
