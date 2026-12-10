import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";

/**
 * GET /api/admin/telegram/subscribers — Get subscriber stats (admin only)
 */
export async function GET() {
  try {
    const session = await auth();

    if (!session || !session.user || session.user.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const [total, verified, blocked] = await Promise.all([
      prisma.orm.public.User
        .where((u) => u.telegramChatId.isNotNull())
        .aggregate((a) => ({ n: a.count() })),
      prisma.orm.public.User
        .where((u) => u.telegramChatId.isNotNull())
        .where({ telegramVerified: true, isBlocked: false })
        .aggregate((a) => ({ n: a.count() })),
      prisma.orm.public.User
        .where((u) => u.telegramChatId.isNotNull())
        .where({ isBlocked: true })
        .aggregate((a) => ({ n: a.count() })),
    ]);

    return NextResponse.json({ total: total.n, verified: verified.n, blocked: blocked.n });
  } catch (error) {
    console.error("Admin telegram subscribers GET error:", error);
    return NextResponse.json({ error: "Failed to fetch subscriber stats" }, { status: 500 });
  }
}
