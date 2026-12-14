// app/api/nse/price-band-hitters/route.ts
import { NextResponse } from "next/server";
import { nseFetchSWR } from "@/lib/nse-swr";
import { normalizePriceBandHitters } from "@/lib/nse/normalize";
import logger from "@/lib/logger";

export async function GET() {
  try {
    const { data, stale } = await nseFetchSWR(
      "nse:price-band-hitters",
      "/api/live-analysis-price-band-hitter",
      "",
      {
        tier: "hot",
        ttl: 20,
        swrTtl: 20,
      }
    );

    return NextResponse.json(
      { ...normalizePriceBandHitters(data), stale },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    logger.warn({ msg: "Price band hitters: NSE fetch failed, returning empty", error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json(
      { ...normalizePriceBandHitters(null), stale: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}
