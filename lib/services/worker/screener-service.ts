// lib/services/worker/screener-service.ts
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { isDbUnavailableError, isPlanLimitBreakerOpen } from "@/lib/db-utils";
import { scanStocks } from "@/lib/services/tradingview-service";

/**
 * Screener Service - Handles periodic synchronization of TradingView screener data
 */

/**
 * Perform a full daily sync of TradingView screener data for the Indian market
 */
export async function syncDailyScreener(): Promise<{ success: boolean; recordCount: number; message?: string }> {
    // Normalize current date to midnight for daily snapshots
    const now = new Date();
    const syncDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    logger.info({ msg: "Starting daily screener sync", syncDate: syncDate.toISOString() });

    try {
        // 1. Check if sync already exists for today
        const existingSync = await db8.orm.public.DailyScreenerSync.first({ syncDate });

        if (existingSync && existingSync.status === "completed") {
            logger.info({ msg: "Screener sync already completed for today", syncDate: syncDate.toISOString() });
            return { success: true, recordCount: existingSync.recordCount, message: "Sync already exists for today" };
        }

        // 2. Fetch full screener data from TradingView
        // We'll fetch a larger range to get complete market data
        // TradingView usually allows up to 500-1000 per request, we might need multiple calls or one large one
        // Let's start with 1000 for NIFTY/Smallcap/Midcap coverage
        const results = await scanStocks({
            filter: [
                { left: "exchange", operation: "equal", right: "NSE" },
            ],
            range: { from: 0, to: 2000 }, // Fetch top 2000 stocks
        });

        if (!results || results.length === 0) {
            throw new Error("No results fetched from TradingView");
        }

        // 3. Store in the database as a daily snapshot (JSONB)
        const syncData = {
            data: results as any,
            recordCount: results.length,
            status: "completed",
        };
        const existing = await db8.orm.public.DailyScreenerSync.first({ syncDate });
        if (existing) {
            await db8.orm.public.DailyScreenerSync.where({ id: existing.id }).update({
                ...syncData,
                updatedAt: new Date(),
            });
        } else {
            await db8.orm.public.DailyScreenerSync.create({
                syncDate,
                ...syncData,
            });
        }

        logger.info({ msg: "Daily screener sync completed", recordCount: results.length, syncId: existing?.id });
        return { success: true, recordCount: results.length };
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error({ msg: "Daily screener sync failed", error: errorMessage });

        // Save failed status if possible
        try {
            const existing = await db8.orm.public.DailyScreenerSync.first({ syncDate });
            if (existing) {
                await db8.orm.public.DailyScreenerSync.where({ id: existing.id }).update({
                    status: "failed",
                    error: errorMessage,
                });
            } else {
                await db8.orm.public.DailyScreenerSync.create({
                    syncDate,
                    data: [],
                    status: "failed",
                    error: errorMessage,
                });
            }
        } catch (e) {
            logger.error({ msg: "Failed to log screener sync failure to DB", error: e });
        }

        return { success: false, recordCount: 0, message: errorMessage };
    }
}

/**
 * Get the latest available screener snapshot
 * Hold-aware: during a Prisma plan-limit hold (breaker open) this skips the
 * DB read entirely (fail-open → null) so hot public pages degrade to a live
 * TradingView scan instead of 500ing. Transient DB errors also degrade to null.
 */
export async function getLatestScreenerData() {
    if (isPlanLimitBreakerOpen()) {
        logger.warn({ msg: "Screener: breaker open — skipping DB snapshot read" });
        return null;
    }
    try {
        return await db8.orm.public.DailyScreenerSync
            .orderBy((r) => r.syncDate.desc())
            .first();
    } catch (err) {
        if (isDbUnavailableError(err) || (err instanceof Error && err.name === "PlanLimitOpenError")) {
            logger.warn({ msg: "Screener: DB unavailable — degrading to live scan", error: err instanceof Error ? err.message : String(err) });
            return null;
        }
        throw err;
    }
}
