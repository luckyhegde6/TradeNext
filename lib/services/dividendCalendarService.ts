/**
 * Dividend Calendar Service
 *
 * Fetches and enriches dividend corporate actions for the dividend calendar page.
 * Computes estimated dividend income based on user holdings.
 */

import prisma, { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { isDbUnavailableError } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";
import { mapMirrorCorporateAction } from "@/lib/services/corpActionMirror";

/* ─── Types ─── */

export interface DividendEvent {
  id: number;
  symbol: string;
  companyName: string;
  exDate: string | null;
  recordDate: string | null;
  dividendPerShare: number | null;
  dividendYield: number | null;
  currentPrice: number | null;
  faceValue: string | null;
  ratio: string | null;
  actionType: string;
  source: string;
  isin: string | null;
}

export interface DividendSummary {
  upcomingCount: number;
  estMonthlyIncome: number;
  estAnnualIncome: number;
  avgYield: number | null;
  totalDividends: number;
}

export interface MonthlyIncome {
  month: number; // 1-12
  year: number;
  label: string; // e.g., "Jan 2026"
  income: number;
  count: number;
}

export interface DividendCalendarData {
  dividends: DividendEvent[];
  summary: DividendSummary;
  monthlyIncome: MonthlyIncome[];
  month: number;
  year: number;
}

/* ─── Service Functions ─── */

/**
 * Get dividends for a specific month/year with enrichment.
 */
export async function getDividendCalendar(
  month: number,
  year: number,
  userId?: number
): Promise<DividendCalendarData> {
  const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

  const dividends = await fetchDividends(startDate, endDate);
  const enriched = await enrichWithPrices(dividends);
  const userHoldings = userId ? await getUserSymbolHolding(userId) : new Map<string, number>();
  const summary = computeSummary(enriched, userHoldings);
  const monthlyIncome = await getMonthlyIncomeProjection(userId);

  return {
    dividends: enriched,
    summary,
    monthlyIncome,
    month,
    year,
  };
}

/**
 * Get all upcoming dividends (exDate >= today).
 */
export async function getUpcomingDividends(
  limit = 50,
  userId?: number
): Promise<DividendEvent[]> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const endDate = new Date(Date.UTC(today.getFullYear() + 1, 11, 31, 23, 59, 59, 999));

  const dividends = await fetchDividends(today, endDate, limit);
  return enrichWithPrices(dividends);
}

/**
 * Get dividend summary for ALL upcoming dividends (today → next 12 months),
 * computed from the upcoming list rather than a month-scoped calendar view.
 *
 * The month-scoped `getDividendCalendar().summary` (via `computeSummary`'s
 * `exDate >= now` filter) zeroes out once the viewed month's ex-dates pass —
 * e.g. viewing August after Aug 9 shows 0/₹0/₹0/— even though September
 * dividends exist. The "Upcoming Dividends / Est. Income / Avg Yield" cards
 * on the Recommendations + dividends pages should reflect upcoming data, so
 * they use this function.
 */
export async function getUpcomingDividendSummary(userId?: number): Promise<DividendSummary> {
  const dividends = await getUpcomingDividends(500, userId);
  const userHoldings = userId ? await getUserSymbolHolding(userId) : new Map<string, number>();
  return computeSummary(dividends, userHoldings);
}

/**
 * Get monthly income projection for the next 12 months.
 */
export async function getMonthlyIncomeProjection(
  userId?: number
): Promise<MonthlyIncome[]> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const endDate = new Date(Date.UTC(today.getFullYear() + 1, 11, 31, 23, 59, 59, 999));

  const dividends = await fetchDividends(today, endDate, 500);
  const enriched = await enrichWithPrices(dividends);
  const userHoldings = userId ? await getUserSymbolHolding(userId) : new Map<string, number>();

  // Group by month
  const monthMap = new Map<string, { income: number; count: number }>();

  for (const d of enriched) {
    if (!d.exDate) continue;
    const date = new Date(d.exDate);
    const key = `${date.getFullYear()}-${date.getMonth() + 1}`;
    const existing = monthMap.get(key) || { income: 0, count: 0 };
    const qty = userHoldings.get(d.symbol) || 0;
    existing.income += (d.dividendPerShare || 0) * qty;
    existing.count += 1;
    monthMap.set(key, existing);
  }

  // Convert to array sorted by date
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, val]) => {
      const [y, m] = key.split("-").map(Number);
      return {
        month: m,
        year: y,
        label: `${monthNames[m - 1]} ${y}`,
        income: val.income,
        count: val.count,
      };
    });
}

/**
 * Get dividend summary stats.
 */
export function computeSummary(
  dividends: DividendEvent[],
  userHoldings: Map<string, number>
): DividendSummary {
  const now = new Date();
  const upcoming = dividends.filter((d) => d.exDate && new Date(d.exDate) >= now);

  let estMonthlyIncome = 0;
  let estAnnualIncome = 0;
  let totalYield = 0;
  let yieldCount = 0;

  for (const d of upcoming) {
    const qty = userHoldings.get(d.symbol) || 0;
    const income = (d.dividendPerShare || 0) * qty;
    const isNextMonth =
      d.exDate &&
      new Date(d.exDate).getMonth() === (now.getMonth() + 1) % 12 &&
      new Date(d.exDate).getFullYear() ===
        (now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear());
    if (isNextMonth) estMonthlyIncome += income;
    estAnnualIncome += income;
    if (d.dividendYield !== null && d.dividendYield !== undefined) {
      totalYield += d.dividendYield;
      yieldCount++;
    }
  }

  return {
    upcomingCount: upcoming.length,
    estMonthlyIncome,
    estAnnualIncome,
    avgYield: yieldCount > 0 ? totalYield / yieldCount : null,
    totalDividends: dividends.length,
  };
}

/* ─── Internal Helpers ─── */

async function fetchDividends(
  startDate: Date,
  endDate: Date,
  limit?: number
): Promise<DividendEvent[]> {
  try {
    // Transitional Jest/mock compatibility: older suites mock the Prisma-7
    // client only; the real runtime always supplies db8.
    if (!db8?.orm?.public?.CorporateAction) {
      const legacy = await prisma.corporateAction.findMany({
        where: { actionType: "DIVIDEND", exDate: { gte: startDate, lte: endDate } },
        orderBy: { exDate: "asc" },
        ...(limit !== undefined ? { take: limit } : {}),
      });
      return legacy.map((r) => ({
        id: r.id,
        symbol: r.symbol,
        companyName: r.companyName,
        exDate: r.exDate?.toISOString() ?? null,
        recordDate: r.recordDate?.toISOString() ?? null,
        dividendPerShare: r.dividendPerShare != null ? Number(r.dividendPerShare) : null,
        dividendYield: r.dividendYield != null ? Number(r.dividendYield) : null,
        currentPrice: null,
        faceValue: r.faceValue ?? null,
        ratio: r.ratio ?? null,
        actionType: r.actionType,
        source: r.source,
        isin: r.isin ?? null,
      }));
    }
    const baseQuery = db8.orm.public.CorporateAction.where({ actionType: "DIVIDEND" })
      .where((c) => c.exDate.gte(startDate))
      .where((c) => c.exDate.lte(endDate))
      .orderBy((c) => c.exDate.asc())
      .select(
        "id",
        "symbol",
        "companyName",
        "exDate",
        "recordDate",
        "dividendPerShare",
        "dividendYield",
        "faceValue",
        "ratio",
        "actionType",
        "source",
        "isin",
      );
    const records = await (limit !== undefined ? baseQuery.limit(limit) : baseQuery).all();

    return records.map((r) => ({
      id: r.id,
      symbol: r.symbol,
      companyName: r.companyName,
      exDate: r.exDate?.toISOString() ?? null,
      recordDate: r.recordDate?.toISOString() ?? null,
      dividendPerShare: r.dividendPerShare ? Number(r.dividendPerShare) : null,
      dividendYield: r.dividendYield ? Number(r.dividendYield) : null,
      currentPrice: null,
      faceValue: r.faceValue,
      ratio: r.ratio,
      actionType: r.actionType,
      source: r.source,
      isin: r.isin,
    }));
  } catch (error) {
    // During a plan-limit hold (P6003) Prisma is unavailable — serve dividends
    // from the SQLite mirror instead of reporting an empty calendar (BUGS 17).
    if (isDbUnavailableError(error)) {
      const mirrored = fetchMirrorDividends(startDate, endDate, limit);
      if (mirrored.length) {
        logger.warn({
          msg: "Dividends: DB unavailable — serving SQLite mirror",
          count: mirrored.length,
        });
        return mirrored;
      }
    }
    logger.error({ msg: "Failed to fetch dividends", error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

/**
 * Mirror fallback for `fetchDividends`: reads DIVIDEND rows from the SQLite
 * `corporate_action` mirror (raw snake_case) and maps them to `DividendEvent`.
 * Never throws; returns `[]` when the mirror is unavailable.
 */
function fetchMirrorDividends(
  startDate: Date,
  endDate: Date,
  limit?: number
): DividendEvent[] {
  const sqlite = getSqliteFallback();
  if (!sqlite?.isReady()) return [];

  const startMs = startDate.getTime();
  const endMs = endDate.getTime();
  const out: DividendEvent[] = [];

  for (const raw of sqlite.getCorporateActions(500)) {
    const action = mapMirrorCorporateAction(raw);
    if (action.actionType !== "DIVIDEND" || !action.exDate) continue;
    const ms = new Date(action.exDate).getTime();
    if (Number.isNaN(ms) || ms < startMs || ms > endMs) continue;

    out.push({
      id: Number(action.id),
      symbol: action.symbol,
      companyName: action.companyName ?? action.symbol,
      exDate: action.exDate,
      recordDate: action.recordDate,
      dividendPerShare: action.dividendPerShare,
      dividendYield: action.dividendYield,
      currentPrice: null,
      faceValue: action.faceValue,
      ratio: action.ratio,
      actionType: action.actionType,
      source: action.source,
      isin: action.isin,
    });
    if (limit !== undefined && out.length >= limit) break;
  }

  return out.sort((a, b) => (a.exDate ?? "").localeCompare(b.exDate ?? ""));
}

async function enrichWithPrices(dividends: DividendEvent[]): Promise<DividendEvent[]> {
  const uniqueSymbols = [...new Set(dividends.map((d) => d.symbol).filter(Boolean))];
  if (uniqueSymbols.length === 0) return dividends;

  let priceMap = new Map<string, number | null>();

  try {
    const priceRows = await db8.orm.public.DailyPrice.where((d) => d.ticker.in(uniqueSymbols))
      .orderBy([(d) => d.ticker.asc(), (d) => d.tradeDate.desc()])
      .distinctOn("ticker")
      .select("ticker", "close")
      .all();
    for (const row of priceRows) {
      priceMap.set(row.ticker, Number(row.close));
    }
  } catch (error) {
    logger.warn({ msg: "Failed to fetch prices for dividend enrichment", error: error instanceof Error ? error.message : String(error) });
  }

  return dividends.map((d) => {
    const currentPrice = priceMap.get(d.symbol) ?? null;
    return {
      ...d,
      currentPrice,
      dividendYield:
        d.dividendPerShare && currentPrice && currentPrice > 0
          ? (d.dividendPerShare / currentPrice) * 100
          : d.dividendYield,
    };
  });
}

/**
 * Get the quantity held by a user for each symbol.
 * Holdings are computed dynamically from BUY/SELL transactions.
 */
async function getUserSymbolHolding(userId: number): Promise<Map<string, number>> {
  try {
    const portfolios = await db8.orm.public.Portfolio.where({ userId })
      .include("transactions", (tx) => tx.select("ticker", "side", "quantity"))
      .all();

    const holdingMap = new Map<string, number>();

    for (const portfolio of portfolios) {
      for (const tx of portfolio.transactions) {
        const qty = Number(tx.quantity);
        const current = holdingMap.get(tx.ticker) || 0;
        if (tx.side === "BUY") {
          holdingMap.set(tx.ticker, current + qty);
        } else if (tx.side === "SELL") {
          holdingMap.set(tx.ticker, Math.max(0, current - qty));
        }
      }
    }

    return holdingMap;
  } catch (error) {
    logger.warn({ msg: "Failed to fetch user holdings for dividend estimation", error: error instanceof Error ? error.message : String(error) });
    return new Map();
  }
}
