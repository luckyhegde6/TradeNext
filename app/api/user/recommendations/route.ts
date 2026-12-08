import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db8 } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  try {
    const session = await auth();
    if (!session || !session.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const recommendations = await db8.orm.public.StockRecommendation
      .where({ isActive: true })
      .orderBy((r) => r.createdAt.desc())
      .limit(10)
      .all();

    return NextResponse.json(recommendations);
  } catch (error) {
    console.error('User recommendations GET error:', error);
    return NextResponse.json({ error: "Failed to fetch recommendations" }, { status: 500 });
  }
}
