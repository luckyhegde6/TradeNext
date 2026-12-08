// app/api/corporate-actions/route.ts
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import logger from "@/lib/logger";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    
    // Optional authentication: allow public view
    // const session = await auth();

    // Filters
    const actionType = url.searchParams.get("type");
    const symbol = url.searchParams.get("symbol");
    const fromDate = url.searchParams.get("fromDate");
    const toDate = url.searchParams.get("toDate");
    const source = url.searchParams.get("source");

    let query = prisma.orm.public.CorporateAction;

    if (actionType) {
      query = query.where({ actionType });
    }
    if (symbol) {
      const symbolFilter = `%${symbol.toUpperCase()}%`;
      query = query.where((a) => a.symbol.like(symbolFilter));
    }
    if (source) {
      query = query.where({ source });
    }
    if (fromDate) {
      const from = new Date(fromDate);
      query = query.where((a) => a.exDate.gte(from));
    }
    if (toDate) {
      const endDate = new Date(toDate);
      endDate.setHours(23, 59, 59, 999);
      query = query.where((a) => a.exDate.lte(endDate));
    }

    const actions = await query
      .select(
        'id', 'symbol', 'companyName', 'series', 'subject', 'actionType',
        'exDate', 'recordDate', 'effectiveDate', 'faceValue', 'oldFV', 'newFV',
        'ratio', 'dividendPerShare', 'dividendYield', 'isin',
        'bookClosureStartDate', 'bookClosureEndDate', 'announcementDate', 'source',
      )
      .orderBy([(a) => a.exDate.desc(), (a) => a.createdAt.desc()])
      .all();

    // Format dates as ISO strings and convert Decimal to number
    const formatted = actions.map(a => ({
      ...a,
      exDate: a.exDate?.toISOString(),
      recordDate: a.recordDate?.toISOString(),
      effectiveDate: a.effectiveDate?.toISOString(),
      bookClosureStartDate: a.bookClosureStartDate?.toISOString(),
      bookClosureEndDate: a.bookClosureEndDate?.toISOString(),
      announcementDate: a.announcementDate?.toISOString(),
      // Convert Decimal to number
      dividendPerShare: a.dividendPerShare ? Number(a.dividendPerShare) : null,
      dividendYield: a.dividendYield ? Number(a.dividendYield) : null,
    }));

    logger.info({ msg: 'Fetched corporate actions', count: formatted.length, filters: { actionType, symbol, source } });

    return NextResponse.json({ data: formatted });
  } catch (e) {
    logger.error({ msg: "Failed to fetch corporate actions", error: e });
    return NextResponse.json({ error: "Failed to fetch corporate actions" }, { status: 500 });
  }
}
