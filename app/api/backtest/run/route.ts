/**
 * POST /api/backtest/run
 *
 * Run a backtest for a single symbol against historical DailyPrice data.
 * Entry/exit are defined via the FilterGroup condition tree.
 *
 * Request body:
 * {
 *   symbol: string;
 *   entryFilter: FilterGroup;
 *   profitTarget?: number;
 *   stopLoss?: number;
 *   trailingStop?: number;
 *   maxHoldingBars?: number;
 *   initialCapital: number;
 *   positionSizePercent?: number;
 *   name?: string;
 * }
 */

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { filterGroupSchema } from "@/lib/screener/condition-tree";
import { runBacktest } from "@/lib/screener/backtest-engine";
import { getBacktestData } from "@/lib/services/backtestDataService";
import logger from "@/lib/logger";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const {
      symbol,
      entryFilter,
      profitTarget,
      stopLoss,
      trailingStop,
      maxHoldingBars,
      initialCapital,
      positionSizePercent,
      name,
    } = body;

    // --- Validation ---
    if (!symbol || typeof symbol !== "string") {
      return NextResponse.json({ error: "symbol is required" }, { status: 400 });
    }

    if (!entryFilter) {
      return NextResponse.json({ error: "entryFilter is required" }, { status: 400 });
    }

    // Validate entry filter against Zod schema
    const filterResult = filterGroupSchema.safeParse(entryFilter);
    if (!filterResult.success) {
      return NextResponse.json({
        error: "Invalid entryFilter",
        details: filterResult.error.issues,
      }, { status: 400 });
    }

    if (!initialCapital || typeof initialCapital !== "number" || initialCapital <= 0) {
      return NextResponse.json({ error: "initialCapital must be a positive number" }, { status: 400 });
    }

    const symbolUpper = symbol.toUpperCase();

    // --- Derive symbol presence for source labeling (no hard 404) ---
    // A symbol missing from the `symbols` table (fresh listing, BE/BZ series,
    // or an unknown ticker) falls through to the getBacktestData chain
    // (memory → backtest_history → daily_prices → NSE); the only "no data"
    // failure is the barCount guard below.
    const symbolRecord = await prisma.orm.public.Symbol.first({
      symbol: symbolUpper,
    });
    const symbolSource = symbolRecord ? "known" : "unlisted";

    if (!symbolRecord) {
      logger.warn({
        msg: "Backtest fall-through: symbol not in static table, using data chain",
        symbol: symbolUpper,
        symbolSource,
      });
    }

    // --- Fetch historical OHLCV data (memory → temp table → NSE API) ---
    // The backtest path uses its own temp cache (BacktestHistory) so ad-hoc
    // NSE fetches never bloat the main daily_prices table. DB is only touched
    // on memory miss (1 read) and NSE fetch (1 upsert), then age-pruned.
    const data = await getBacktestData(symbolUpper);

    if (data.barCount < 50) {
      return NextResponse.json({
        error: `Insufficient historical data for ${symbol}. Found ${data.barCount} bars, need at least 50.`,
      }, { status: 400 });
    }

    const ohlcv = data.ohlcv;
    const rangeStart = data.rangeStart;
    const rangeEnd = data.rangeEnd;

    // --- Run the backtest ---
    const result = runBacktest(symbol, ohlcv, {
      entryFilter: filterResult.data as any,
      profitTarget,
      stopLoss,
      trailingStop,
      maxHoldingBars,
      initialCapital,
      positionSizePercent,
    });

    // --- Save to database ---
    const backtestRun = await prisma.orm.public.BacktestRun.include('trades').create({
      userId: Number(session.user.id),
      name: name || `Backtest: ${symbol} - ${new Date().toLocaleDateString()}`,
      entryFilter: body.entryFilter as any,
      exitFilter: body.exitFilter || null,
      startDate: rangeStart,
      endDate: rangeEnd,
      initialCapital: String(initialCapital),
      totalTrades: result.metrics.totalTrades,
      winRate: String(result.metrics.winRate),
      totalPnl: String(result.metrics.totalReturn),
      maxDrawdown: String(result.metrics.maxDrawdownPercent),
      sharpeRatio: String(result.metrics.sharpeRatio),
      status: "completed",
      // Create trades relation
      trades: (trades) => trades.create(result.trades.map((t) => ({
        symbol,
        entryDate: new Date(t.entryDate),
        exitDate: t.exitDate ? new Date(t.exitDate) : null,
        entryPrice: String(t.entryPrice),
        exitPrice: t.exitPrice === null ? null : String(t.exitPrice),
        quantity: t.quantity,
        pnl: String(t.pnl),
        pnlPercent: String(t.pnlPercent),
        exitReason: t.exitReason,
      }))),
    });

    logger.info({
      msg: "Backtest completed",
      userId: session.user.id,
      symbol,
      trades: result.trades.length,
      totalReturn: result.metrics.totalReturnPercent,
    });

    return NextResponse.json({
      success: true,
      run: {
        id: backtestRun.id,
        name: backtestRun.name,
        status: backtestRun.status,
        totalTrades: backtestRun.totalTrades,
        winRate: Number(backtestRun.winRate),
        totalPnl: Number(backtestRun.totalPnl),
        maxDrawdown: Number(backtestRun.maxDrawdown),
        sharpeRatio: Number(backtestRun.sharpeRatio),
      },
      metrics: result.metrics,
      trades: result.trades,
      barCount: result.barCount,
      dataSource: data.source,
      symbolSource,
    });
  } catch (error) {
    logger.error({ msg: "Backtest failed", error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: "Backtest failed" }, { status: 500 });
  }
}
