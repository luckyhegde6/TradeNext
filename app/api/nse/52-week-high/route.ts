// app/api/nse/52-week-high/route.ts
// The 52-week-high page splits across two NSE endpoints: counts
// (/api/live-analysis-52weekhighstock) and rows (/api/live-analysis-data-52weekhighstock).
import { NextResponse } from "next/server";
import { nseFetchSWR } from "@/lib/nse-swr";
import { normalize52WeekHigh } from "@/lib/nse/normalize";
import logger from "@/lib/logger";

const OPTIONS = { tier: "hot" as const, ttl: 20, swrTtl: 20 };

export async function GET() {
  try {
    const [counts, rows] = await Promise.all([
      nseFetchSWR("nse:52-week-high-count", "/api/live-analysis-52weekhighstock", "", OPTIONS),
      nseFetchSWR("nse:52-week-high-data", "/api/live-analysis-data-52weekhighstock", "", OPTIONS),
    ]);

    return NextResponse.json(
      { ...normalize52WeekHigh(counts.data, rows.data), stale: counts.stale || rows.stale },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    logger.warn({ msg: "52-week high: NSE fetch failed, returning empty", error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json(
      { ...normalize52WeekHigh(null), stale: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}
