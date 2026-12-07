import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";

export const runtime = "nodejs";

/**
 * GET /api/admin/alerts/telegram
 *
 * Returns Telegram subscribers, delivery logs, and call logs for admin observability.
 * Auth: Admin only.
 *
 * Query params:
 *   section=subscribers  — List of RecommendationAlertSubscription with user info
 *   section=deliveries   — AuditLog entries for TELEGRAM_* actions
 *   section=calls        — AuditLog entries for AI_AGENT_* actions (Telegram bot calls)
 *   section=stats        — Aggregate counts
 *   limit=100            — Max records (default 100)
 *   offset=0             — Pagination offset
 */
export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const section = searchParams.get("section") || "stats";
    const limit = Math.min(parseInt(searchParams.get("limit") || "100"), 500);
    const offset = parseInt(searchParams.get("offset") || "0");

    switch (section) {
      case "subscribers": {
        const [subs, total] = await Promise.all([
          prisma.orm.public.RecommendationAlertSubscription
            .orderBy((s) => s.createdAt.desc())
            .offset(offset)
            .limit(limit)
            .all(),
          prisma.orm.public.RecommendationAlertSubscription.aggregate((a) => ({ n: a.count() })),
        ]);

        // Enrich with user info
        const userIds = [...new Set(subs.map((s) => s.userId))];
        const users = await prisma.orm.public.User
          .where((u) => u.id.in(userIds))
          .select("id", "email", "name")
          .all();
        const userMap = new Map(users.map((u) => [u.id, u]));

        return NextResponse.json({
          subscribers: subs.map((s) => ({
            ...s,
            user: userMap.get(s.userId) || null,
          })),
          total: total.n,
          limit,
          offset,
        });
      }

      case "deliveries": {
        const actions = [
          "TELEGRAM_SUBSCRIBE",
          "TELEGRAM_UNSUBSCRIBE",
          "TELEGRAM_COMMAND",
          "TELEGRAM_BROADCAST",
        ];

        const [logs, total] = await Promise.all([
          prisma.orm.public.AuditLog
            .where((l) => l.action.in(actions))
            .orderBy((l) => l.createdAt.desc())
            .offset(offset)
            .limit(limit)
            .all(),
          prisma.orm.public.AuditLog
            .where((l) => l.action.in(actions))
            .aggregate((a) => ({ n: a.count() })),
        ]);

        return NextResponse.json({
          deliveries: logs,
          total: total.n,
          limit,
          offset,
        });
      }

      case "calls": {
        const actions = [
          "AI_AGENT_TRIGGER",
          "AI_AGENT_SUCCESS",
          "AI_AGENT_FAILURE",
          "AI_AGENT_FALLBACK",
        ];

        const [logs, total] = await Promise.all([
          prisma.orm.public.AuditLog
            .where((l) => l.action.in(actions))
            .orderBy((l) => l.createdAt.desc())
            .offset(offset)
            .limit(limit)
            .all(),
          prisma.orm.public.AuditLog
            .where((l) => l.action.in(actions))
            .aggregate((a) => ({ n: a.count() })),
        ]);

        return NextResponse.json({
          calls: logs,
          total: total.n,
          limit,
          offset,
        });
      }

      case "stats":
      default: {
        const telegramActions = [
          "TELEGRAM_SUBSCRIBE",
          "TELEGRAM_UNSUBSCRIBE",
          "TELEGRAM_COMMAND",
          "TELEGRAM_BROADCAST",
        ];
        const aiActions = [
          "AI_AGENT_TRIGGER",
          "AI_AGENT_SUCCESS",
          "AI_AGENT_FAILURE",
          "AI_AGENT_FALLBACK",
        ];
        const [
          totalSubscribers,
          activeSubscribers,
          totalTelegramEvents,
          totalAIEvents,
          recentSubscribers,
        ] = await Promise.all([
          prisma.orm.public.RecommendationAlertSubscription.aggregate((a) => ({ n: a.count() })),
          prisma.orm.public.RecommendationAlertSubscription
            .where({ isActive: true })
            .aggregate((a) => ({ n: a.count() })),
          prisma.orm.public.AuditLog
            .where((l) => l.action.in(telegramActions))
            .aggregate((a) => ({ n: a.count() })),
          prisma.orm.public.AuditLog
            .where((l) => l.action.in(aiActions))
            .aggregate((a) => ({ n: a.count() })),
          prisma.orm.public.RecommendationAlertSubscription
            .select("id", "userId", "chatId", "isActive", "createdAt")
            .orderBy((s) => s.createdAt.desc())
            .limit(5)
            .all(),
        ]);

        return NextResponse.json({
          totalSubscribers: totalSubscribers.n,
          activeSubscribers: activeSubscribers.n,
          inactiveSubscribers: totalSubscribers.n - activeSubscribers.n,
          totalTelegramEvents: totalTelegramEvents.n,
          totalAIEvents: totalAIEvents.n,
          recentSubscribers,
        });
      }
    }
  } catch (err) {
    logger.error({
      msg: "Admin: Failed to get Telegram data",
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Failed to get Telegram data" },
      { status: 500 }
    );
  }
}
