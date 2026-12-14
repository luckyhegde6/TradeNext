import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

// Public read of published ("active") market-watch items.
// Only minimal, safe fields leave the server — never createdBy or free-form extras.
export async function GET() {
  try {
    const rows = await prisma.orm.public.StockRecommendation
      .where({ isActive: true })
      .orderBy((r) => r.updatedAt.desc())
      .all();

    const items = rows.map((row) => ({
      symbol: row.symbol,
      recommendation: row.recommendation,
      targetPrice: row.targetPrice == null ? null : String(row.targetPrice),
      analysis: row.analysis,
      imageUrl: row.imageUrl,
      updatedAt: row.updatedAt,
    }));

    return NextResponse.json({ items }, { headers: NO_STORE });
  } catch (error) {
    logger.error({
      msg: "Market watch fetch failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ items: [] }, { headers: NO_STORE });
  }
}
