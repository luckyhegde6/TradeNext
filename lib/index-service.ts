import prisma from "@/lib/prisma";
import cache, { staticCache } from "@/lib/cache"; // NodeCache
import { nseFetch } from "@/lib/nse-client";
import { MARKET_HOLIDAYS } from "@/lib/constants";
import { isMarketOpen, getRecommendedTTL } from "@/lib/market-hours";
import logger from "@/lib/logger";
import type { Models } from "@/prisma/generated/contract";

const INDEX_MAPPING: Record<string, string> = {
    'NIFTY 50': 'NIFTY 50',
    'NIFTY BANK': 'NIFTY BANK',
    'NIFTY IT': 'NIFTY IT',
    'NIFTY NEXT 50': 'NIFTY NEXT 50',
    'NIFTY MIDCAP 50': 'NIFTY MIDCAP 50',
    'NIFTY SMALLCAP 100': 'NIFTY SMALLCAP 100',
    'INDIA VIX': 'INDIA VIX',
    'NIFTY AUTO': 'NIFTY AUTO',
    'NIFTY PHARMA': 'NIFTY PHARMA',
};

// Helper to get the target "trading day" for chart
function getTargetDate() {
    const now = new Date();
    // If today is a trading day and time is past market start, use today.
    // If weekend, fallback.
    const day = now.getDay();
    if (day === 0) { // Sunday -> Friday
        const d = new Date(now); d.setDate(now.getDate() - 2); return d;
    }
    if (day === 6) { // Saturday -> Friday
        const d = new Date(now); d.setDate(now.getDate() - 1); return d;
    }
    return now;
}

function parseNseDate(dateStr: string): Date {
    // Format: "05-Dec-2025 15:30" or "05-Dec-2025"
    if (!dateStr) return new Date();
    return new Date(dateStr);
}

export async function getIndexChartData(indexName: string, timeframe: string = '1D') {
    const cacheKey = `nse:index:${indexName}:chart:${timeframe}`;

    // For 1D data, we can try to get from DB first
    if (timeframe === '1D') {
        const targetDate = getTargetDate();
        const startOfDay = new Date(targetDate); startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(targetDate); endOfDay.setHours(23, 59, 59, 999);

        let dbCount = 0;
        try {
            const countPromise = prisma.orm.public.IndexPoint
                .where({ indexName: indexName })
                .where((p) => p.time.gte(startOfDay))
                .where((p) => p.time.lte(endOfDay))
                .aggregate((a) => ({ n: a.count() }))
                .then((r) => r.n);
            const timeoutPromise = new Promise<number>((_, reject) =>
                setTimeout(() => reject(new Error('Database count timeout')), 3000)
            );
            dbCount = await Promise.race([countPromise, timeoutPromise]);
        } catch (dbError) {
            logger.warn(`Database count query failed for ${indexName}:`, dbError instanceof Error ? dbError.message : dbError);
            dbCount = 0;
        }

        if (dbCount > 10) {
            const points = await prisma.orm.public.IndexPoint
                .where({ indexName: indexName })
                .where((p) => p.time.gte(startOfDay))
                .where((p) => p.time.lte(endOfDay))
                .select('time', 'close')
                .orderBy((p) => p.time.asc())
                .all();
            const grapthData = points.map(p => [p.time.getTime(), Number(p.close)]);
            return { grapthData };
        }
    }

    // Check cache
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    // Fetch from NSE
    const nseSymbol = INDEX_MAPPING[indexName] || indexName;
    const qs = `?functionName=getGraphChart&&type=${encodeURIComponent(nseSymbol)}&flag=${timeframe}`;
    try {

        const rawData = await nseFetch("/api/NextApi/apiClient", qs) as any;

        const grapthData = rawData?.data?.grapthData || rawData?.grapthData || [];
        const normalizedData = { grapthData };

        // Cache: 1 minute for intraday, 1 hour for historical
        const ttl = timeframe === '1D' ? 60 : 3600;
        cache.set(cacheKey, normalizedData, ttl);

        // Hydroate DB only for 1D intraday data
        if (timeframe === '1D' && Array.isArray(grapthData) && grapthData.length > 0) {
            (async () => {
                try {

                    const records = grapthData.map((p: any) => ({
                        indexName,
                        time: new Date(p[0]),
                        close: String(p[1]),
                    }));
                    await prisma.orm.public.IndexPoint.createAll(records, { onConflict: 'skip' });
                } catch (err) {
                    logger.error("Error hydrating index points:", err);
                }
            })();
        }

        return normalizedData;
    } catch (e) {
        logger.error(
            "Failed to fetch index chart for index %s with timeframe %s:",
            indexName,
            timeframe,
            e
        ); return { grapthData: [] };
    }
}

export async function getIndexDetails(indexName: string, enablePolling: boolean = false) {
    let dbQuote = null;
    try {
        // Add timeout to database query to prevent hanging
        const queryPromise = prisma.orm.public.IndexQuote.first({ indexName });
        const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Database query timeout')), 5000)
        );

        dbQuote = await Promise.race([queryPromise, timeoutPromise]) as Models.public_IndexQuote | null;
        if (dbQuote) {
            const lastUpdate = dbQuote.updatedAt.getTime();
            const now = Date.now();

            // If market is closed, DB data is likely the last available data and thus "fresh"
            // However, if we are using a remote DB (Prisma Accelerate), we might want to be more careful
            const isStale = (now - lastUpdate) > (process.env.USE_REMOTE_DB === 'true' ? 60000 : 120000);

            if (!isStale || (!isMarketOpen() && (now - lastUpdate) < 3600000)) {
                logger.debug({ msg: 'Using DB data for index details', indexName, marketOpen: isMarketOpen() });
                return dbQuote;
            }
        }
    } catch (dbError) {
        logger.warn({
            msg: 'Database query failed for index, falling back to NSE',
            indexName,
            error: dbError instanceof Error ? dbError.message : String(dbError)
        });
    }

    // Check cache first
    const cacheKey = `nse:index:${indexName}:quote`;
    const cached = cache.get(cacheKey);
    if (cached) {
        logger.debug({ msg: 'Cache hit for index details', indexName });
        return cached;
    }

    const fetchIndexDetails = async () => {
        const qs = `?functionName=getIndexData&&index=${encodeURIComponent(indexName)}`;

        logger.info({ msg: 'Fetching index details from NSE', indexName });


        const rawData = await nseFetch("/api/NextApi/apiClient/indexTrackerApi", qs) as any;
        const data = rawData?.data?.[0] || rawData?.[0] || {};

        // Ensure numeric values for calculations
        const lastPrice = parseFloat(data.lastPrice || data.last || 0);
        const previousClose = parseFloat(data.previousClose || data.prevClose || 0);
        const percChange = parseFloat(data.percChange || data.percentChange || 0);

        // Calculate change properly (lastPrice - previousClose)
        const change = lastPrice - previousClose;

        const quote = {
            indexName: data.indexName || indexName,
            lastPrice: String(lastPrice),
            change: String(change),
            pChange: String(percChange),
            open: String(data.open || 0),
            high: String(data.dayHigh || data.high || 0),
            low: String(data.dayLow || data.low || 0),
            previousClose: String(data.previousClose || data.prevClose || 0),
            yearHigh: String(data.yearHigh || 0),
            yearLow: String(data.yearLow || 0),
            peRatio: String(data.pe || data.peRatio || 0),
            pbRatio: String(data.pb || data.pbRatio || 0),
            dividendYield: String(data.dividendYield || 0),
            marketStatus: data.marketStatus || (isMarketOpen() ? 'Open' : 'Closed'),
            advances: data.advances || 0,
            declines: data.declines || 0,
            unchanged: data.unchanged || 0,
            totalTradedVolume: String(data.totalTradedVolume || 0),
            totalTradedValue: String(data.totalTradedValue || 0),
            timestamp: data.timeVal ? new Date(data.timeVal).toISOString() : new Date().toISOString(),
        };

        // Cache the result with market-aware TTL
        const ttl = isMarketOpen() ? 120 : Math.floor(getRecommendedTTL(120000) / 1000);
        cache.set(cacheKey, quote, ttl);

        // Async database hydration
        (async () => {
            try {
                // shortcut: read-then-write, upgrade once conflictOn types non-PK unique constraints
                const existingQuote = await prisma.orm.public.IndexQuote.first({ indexName });
                const quoteRow = { ...quote, timestamp: new Date(quote.timestamp) };
                if (existingQuote) {
                    await prisma.orm.public.IndexQuote.where({ id: existingQuote.id }).update(quoteRow);
                } else {
                    await prisma.orm.public.IndexQuote.create(quoteRow);
                }
            } catch (err) {
                logger.warn({ msg: 'DB upsert error for index details', indexName, error: err });
            }
        })();

        return quote;
    };

    try {
        return await fetchIndexDetails();
    } catch (e) {
        logger.error({
            msg: 'Failed to fetch index details',
            indexName,
            error: e instanceof Error ? e.message : String(e)
        });

        if (dbQuote) {
            logger.info({ msg: 'Returning cached DB data due to API failure', indexName });
            return dbQuote;
        }

        // Return a fallback response instead of throwing error
        logger.warn({ msg: 'Index not available, returning fallback data', indexName });
        return {
            indexName,
            lastPrice: "0",
            change: "0",
            pChange: "0",
            open: "0",
            high: "0",
            low: "0",
            previousClose: "0",
            yearHigh: "0",
            yearLow: "0",
            peRatio: "0",
            pbRatio: "0",
            dividendYield: "0",
            marketStatus: "Closed",
            advances: 0,
            declines: 0,
            unchanged: 0,
            totalTradedVolume: "0",
            totalTradedValue: "0",
            timestamp: new Date().toISOString(),
        };
    }
}

interface NSEIndexConstituent {
    cmSymbol?: string;
    symbol?: string;
    lasttradedPrice?: number;
    lastPrice?: number;
    last?: number;
    change?: number;
    pchange?: number;
    pChange?: number;
    totaltradedquantity?: number;
    tradedVolume?: number;
    totalTradedVolume?: number | string;
    totaltradedvalue?: number;
    tradedValue?: number;
    totalTradedValue?: number;
    high?: number;
    dayHigh?: number;
    low?: number;
    dayLow?: number;
    yearHigh?: number;
    yearLow?: number;
}

export async function getIndexHeatmap(indexName: string) {
    const cacheKey = `nse:index:${indexName}:heatmap`;
    const cached = cache.get(cacheKey); // Use regular cache for heatmap data
    if (cached) {
        return cached as NSEIndexConstituent[];
    }

    const qs = `?functionName=getConstituents&&index=${encodeURIComponent(indexName)}&&noofrecords=0`;
    try {
        logger.info({ msg: 'Fetching heatmap data from NSE', indexName });

        const rawData = await nseFetch("/api/NextApi/apiClient/indexTrackerApi", qs) as { data?: NSEIndexConstituent[] };
        const items = rawData?.data || [];

        logger.info({ msg: 'Heatmap data fetched', indexName, count: items.length });

        const ttl = isMarketOpen() ? 300 : Math.floor(getRecommendedTTL(300000) / 1000);
        cache.set(cacheKey, items, ttl);

        // Async Hydrate (don't fail the request if DB is unavailable)
        (async () => {
            try {
                for (const item of items) {
                    // Use cmSymbol as the symbol field
                    const symbol = item.cmSymbol || item.symbol;

                    // Skip if symbol is missing or undefined
                    if (!symbol) {
                        logger.warn({ msg: 'Skipping heatmap item without symbol', item });
                        continue;
                    }

                    // Map NSE API fields to our schema
                    const lastPrice = item.lasttradedPrice || item.lastPrice || item.last || 0;
                    const change = item.change || 0;
                    const pChange = item.pchange || item.pChange || 0;
                    const volume = item.totaltradedquantity || item.tradedVolume || item.totalTradedVolume;
                    const value = item.totaltradedvalue || item.tradedValue || item.totalTradedValue || 0;

                    // Ensure no decimal errors - USE symbol VARIABLE
                    // shortcut: read-then-write, upgrade once conflictOn types non-PK unique constraints
                    const existingItem = await prisma.orm.public.IndexHeatmapItem
                        .where({ indexName, symbol })
                        .first();
                    const itemPayload = {
                        lastPrice: String(lastPrice),
                        change: String(change),
                        pChange: String(pChange),
                        volume: volume ? BigInt(Math.floor(Number(volume) * 100000)) : undefined,
                        value: String(value),
                        high: String(item.high || item.dayHigh || 0),
                        low: String(item.low || item.dayLow || 0),
                    };
                    if (existingItem) {
                        await prisma.orm.public.IndexHeatmapItem.where({ id: existingItem.id }).update({
                            ...itemPayload,
                            yearHigh: item.yearHigh === undefined ? undefined : String(item.yearHigh),
                            yearLow: item.yearLow === undefined ? undefined : String(item.yearLow),
                        });
                    } else {
                        await prisma.orm.public.IndexHeatmapItem.create({
                            indexName,
                            symbol,
                            ...itemPayload,
                        });
                    }
                }
            } catch (err) {
                logger.warn({
                    msg: 'Heatmap DB Hydration Error',
                    indexName,
                    error: err instanceof Error ? err.message : String(err)
                });
            }
        })();

        return items;
    } catch (e) {
        logger.error({
            msg: 'Heatmap fetch error, falling back to DB',
            indexName,
            error: e instanceof Error ? e.message : String(e)
        });

        // Fallback to DB - return all items
        const dbItems = await prisma.orm.public.IndexHeatmapItem
            .where({ indexName })
            .all();

        return dbItems.map(item => ({
            symbol: item.symbol,
            lastPrice: item.lastPrice,
            change: item.change,
            pChange: item.pChange,
            volume: item.volume ? Number(item.volume) / 100000 : 0,
            value: item.value,
            high: item.high,
            low: item.low,
        }));
    }
}

export async function getIndexCorporateActions(indexName: string) {
    const cacheKey = `nse:index:${indexName}:corpactions`;
    const cached = staticCache.get(cacheKey); // Use static cache for corporate actions
    if (cached) return cached;

    try {
        // Use the new URL provided by the user for all equities corporate actions
        const data = await nseFetch("https://www.nseindia.com/api/corporates-corporateActions?index=equities") as any;

        // If data is an array, we might want to filter by index constituents if indexName is not "all"
        // For now, return all as it used to do but with the new API
        const actions = Array.isArray(data) ? data : (data?.data || []);

        const ttl = isMarketOpen() ? 1800 : Math.floor(getRecommendedTTL(1800000) / 1000);
        staticCache.set(cacheKey, actions, ttl);
        return actions;
    } catch (e) {
        // Log specific error types
        if (e instanceof Error && e.message.includes('404')) {
            logger.warn(`Corporate actions not available for ${indexName} (API returned 404)`);
        } else {
            logger.error("Corporate actions fetch error", e);
        }
        return [];
    }
}

export async function getIndexAnnouncements(indexName: string) {
    const cacheKey = `nse:index:${indexName}:announcements`;
    const cached = staticCache.get(cacheKey); // Use static cache for announcements
    if (cached) return cached;

    const qs = `?functionName=getAnnouncementsIndices&flag=CAN&&index=${encodeURIComponent(indexName)}`;
    try {

        const rawData = await nseFetch("/api/NextApi/apiClient/indexTrackerApi", qs) as any;
        const data = rawData?.data || [];

        // Sort by broadcastDateTime descending

        const sorted = data.sort((a: any, b: any) => {
            const dateA = parseNseDate(a.broadcastDate);
            const dateB = parseNseDate(b.broadcastDate);
            return dateB.getTime() - dateA.getTime();
        });

        const ttl = isMarketOpen() ? 1800 : Math.floor(getRecommendedTTL(1800000) / 1000);
        staticCache.set(cacheKey, sorted, ttl);

        // Async DB hydration (don't fail the request if DB is unavailable)
        (async () => {
            try {
                for (const item of data) {
                    const broadcastDate = parseNseDate(item.broadcastDate);
                    const exists = (await prisma.orm.public.CorporateAnnouncement
                        .where({ symbol: item.symbol })
                        .where((c) => c.broadcastDateTime.eq(broadcastDate))
                        .aggregate((a) => ({ n: a.count() }))).n;
                    if (exists === 0) {
                        await prisma.orm.public.CorporateAnnouncement.create({
                            symbol: item.symbol,
                            companyName: item.companyName,
                            subject: item.subject,
                            details: item.details,
                            broadcastDateTime: broadcastDate,
                            attachment: item.attachment,
                        });
                    }
                }
            } catch (err) {
                logger.warn("Announcements DB Error (continuing without saving to DB):", err);
            }
        })();

        return sorted;
    } catch (e) {
        logger.error("Announcements fetch error", e);
        return [];
    }
}

/**
 * Get advance/decline data for an index
 * API: /api/NextApi/apiClient/indexTrackerApi?functionName=getAdvanceDecline&&index=NIFTY%2050
 */
export async function getAdvanceDecline(indexName: string) {
    const cacheKey = `nse:index:${indexName}:advdec`;
    const cached = cache.get(cacheKey); // Use regular cache for advance/decline data
    if (cached) return cached;

    const qs = `?functionName=getAdvanceDecline&&index=${encodeURIComponent(indexName)}`;
    try {
        logger.info({ msg: `[Index Service] Fetching advance/decline for ${indexName}` });

        const rawData = await nseFetch("/api/NextApi/apiClient/indexTrackerApi", qs) as any;
        const data = rawData?.data?.[0] || {};

        const result = {
            indexName: data.indexName || indexName,
            advances: data.advance_symbol || 0,
            declines: data.decline_symbol || 0,
            unchanged: data.unchanged_symbol || 0,
            total: data.total_symbol || 0,
            advanceTurnover: data.advance_top_turnover || 0,
            declineTurnover: data.decline_top_turnover || 0,
            unchangedTurnover: data.unchanged_top_turnover || 0,
            totalTurnover: data.total_top_turnover || 0,
        };

        logger.debug({ msg: `[Index Service] Advance/Decline result:`, result });

        const ttl = isMarketOpen() ? 300 : Math.floor(getRecommendedTTL(300000) / 1000);
        cache.set(cacheKey, result, ttl);
        return result;
    } catch (e) {
        logger.error({ msg: `[Index Service] Error fetching advance/decline for ${indexName}:`, error: e instanceof Error ? e.message : String(e) });
        return {
            indexName,
            advances: 0,
            declines: 0,
            unchanged: 0,
            total: 0,
            advanceTurnover: 0,
            declineTurnover: 0,
            unchangedTurnover: 0,
            totalTurnover: 0,
        };
    }
}

// =============================================================================
// Historical Data Fetching Functions (New v1.6.0)
// =============================================================================

/**
 * Get corporate actions from NSE with date range support
 * Daily: https://www.nseindia.com/api/corporates-corporateActions?index=equities
 * Historical: https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=13-03-2025&to_date=13-03-2026
 */
export async function getCorporateActionsHistorical(fromDate?: string, toDate?: string) {
    const cacheKey = `nse:corpActions:historical:${fromDate || 'daily'}:${toDate || 'daily'}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        let url = "https://www.nseindia.com/api/corporates-corporateActions?index=equities";

        // Add date range if provided
        if (fromDate && toDate) {
            url = `https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${fromDate}&to_date=${toDate}`;
        }

        logger.info({ msg: 'Fetching corporate actions from NSE', fromDate, toDate, url: url.split('?')[1] });

        const data = await nseFetch(url) as any;
        const actions = Array.isArray(data) ? data : (data?.data || []);

        // Cache for 1 hour
        const ttl = 3600;
        staticCache.set(cacheKey, actions, ttl);

        logger.info({ msg: 'Corporate actions fetched', count: actions.length, fromDate, toDate });
        return actions;
    } catch (e) {
        logger.error({ msg: 'Corporate actions historical fetch error', fromDate, toDate, error: e });
        return [];
    }
}

/**
 * Get corporate announcements from NSE
 * API: https://www.nseindia.com/api/corporate-announcements?index=equities
 */
export async function getCorporateAnnouncements(symbol?: string, fromDate?: string, toDate?: string) {
    const cacheKey = `nse:announcements:${symbol || 'all'}:${fromDate || 'daily'}:${toDate || 'daily'}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        let url = "https://www.nseindia.com/api/corporate-announcements?index=equities";

        // Add filters if provided
        const params = new URLSearchParams();
        if (symbol) params.set('symbol', symbol);
        if (fromDate) params.set('from_date', fromDate);
        if (toDate) params.set('to_date', toDate);

        if (params.toString()) {
            url += '&' + params.toString();
        }

        logger.info({ msg: 'Fetching corporate announcements from NSE', symbol, fromDate, toDate });

        const data = await nseFetch(url) as any;
        const announcements = Array.isArray(data) ? data : (data?.data || []);

        // Cache for 1 hour
        const ttl = 3600;
        staticCache.set(cacheKey, announcements, ttl);

        logger.info({ msg: 'Corporate announcements fetched', count: announcements.length, symbol, fromDate, toDate });
        return announcements;
    } catch (e) {
        logger.error({ msg: 'Corporate announcements fetch error', symbol, fromDate, toDate, error: e });
        return [];
    }
}

/**
 * Get event calendar from NSE
 * Daily: https://www.nseindia.com/api/event-calendar?
 * Historical: https://www.nseindia.com/api/event-calendar?index=equities&from_date=13-03-2025&to_date=13-03-2026
 */
export async function getEventCalendar(fromDate?: string, toDate?: string) {
    const cacheKey = `nse:eventCalendar:${fromDate || 'daily'}:${toDate || 'daily'}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        let url = "https://www.nseindia.com/api/event-calendar?";

        // Add date range if provided
        if (fromDate && toDate) {
            url = `https://www.nseindia.com/api/event-calendar?index=equities&from_date=${fromDate}&to_date=${toDate}`;
        }

        logger.info({ msg: 'Fetching event calendar from NSE', fromDate, toDate });

        const data = await nseFetch(url) as any;
        const events = Array.isArray(data) ? data : (data?.data || []);

        // Cache for 1 hour
        const ttl = 3600;
        staticCache.set(cacheKey, events, ttl);

        logger.info({ msg: 'Event calendar fetched', count: events.length, fromDate, toDate });
        return events;
    } catch (e) {
        logger.error({ msg: 'Event calendar fetch error', fromDate, toDate, error: e });
        return [];
    }
}

/**
 * Get corporate financial results from NSE
 * API: https://www.nseindia.com/api/corporates-financial-results?index=equities&period=Quarterly
 */
export async function getCorporateResults(period: string = "Quarterly") {
    const cacheKey = `nse:corporateResults:${period}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        const url = `https://www.nseindia.com/api/corporates-financial-results?index=equities&period=${period}`;

        logger.info({ msg: 'Fetching corporate results from NSE', period });

        const data = await nseFetch(url) as any;
        const results = Array.isArray(data) ? data : (data?.data || []);

        // Cache for 1 hour
        const ttl = 3600;
        staticCache.set(cacheKey, results, ttl);

        logger.info({ msg: 'Corporate results fetched', count: results.length, period });
        return results;
    } catch (e) {
        logger.error({ msg: 'Corporate results fetch error', period, error: e });
        return [];
    }
}

/**
 * Get insider trading data from NSE
 * Daily: https://www.nseindia.com/api/corporates-pit?
 * Historical: https://www.nseindia.com/api/corporates-pit?index=equities&from_date=DD-MM-YYYY&to_date=DD-MM-YYYY
 */
export async function getInsiderTrading(fromDate?: string, toDate?: string) {
    const cacheKey = `nse:insiderTrading:${fromDate || 'daily'}:${toDate || 'daily'}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        let url: string;

        if (fromDate && toDate) {
            // Historical data - use index=equities with date range
            url = `https://www.nseindia.com/api/corporates-pit?index=equities&from_date=${fromDate}&to_date=${toDate}`;
        } else {
            // Daily data - use the base endpoint
            url = `https://www.nseindia.com/api/corporates-pit?`;
        }

        logger.info({ msg: 'Fetching insider trading from NSE', url, fromDate, toDate });

        const data = await nseFetch(url) as any;
        const insiderData = Array.isArray(data) ? data : (data?.data || []);

        // Cache for 1 hour
        const ttl = 3600;
        staticCache.set(cacheKey, insiderData, ttl);

        logger.info({ msg: 'Insider trading data fetched', count: insiderData.length, fromDate, toDate });
        return insiderData;
    } catch (e) {
        logger.error({ msg: 'Insider trading fetch error', fromDate, toDate, error: e });
        return [];
    }
}

/**
 * Get financial results comparison for a specific stock from NSE
 * API: https://www.nseindia.com/api/results-comparision?index=equities&symbol=ITC&issuer=ITC%20Limited
 */
export async function getFinancialResultsComparison(symbol: string, issuerName?: string) {
    const cacheKey = `nse:resultsComparison:${symbol}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        const params = new URLSearchParams({
            index: 'equities',
            symbol: symbol
        });

        if (issuerName) {
            params.set('issuer', issuerName);
        }

        const url = `https://www.nseindia.com/api/results-comparision?${params.toString()}`;

        logger.info({ msg: 'Fetching financial results comparison from NSE', symbol, issuerName });

        const data = await nseFetch(url) as any;

        // Cache for 1 hour
        const ttl = 3600;
        staticCache.set(cacheKey, data, ttl);

        logger.info({ msg: 'Financial results comparison fetched', symbol });
        return data;
    } catch (e) {
        logger.error({ msg: 'Financial results comparison fetch error', symbol, issuerName, error: e });
        return null;
    }
}

/**
 * Get list of stocks from NSE equity master
 * API: https://www.nseindia.com/api/equity-master
 */
export async function getEquityMaster() {
    const cacheKey = `nse:equityMaster`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    try {
        const url = `https://www.nseindia.com/api/equity-master`;

        logger.info({ msg: 'Fetching equity master from NSE' });

        const data = await nseFetch(url) as any;

        // Cache for 24 hours
        const ttl = 86400;
        staticCache.set(cacheKey, data, ttl);

        logger.info({ msg: 'Equity master fetched' });
        return data;
    } catch (e) {
        logger.error({ msg: 'Equity master fetch error', error: e });
        return null;
    }
}

/**
 * Get list of stocks from NSE index (e.g., NIFTY TOTAL MARKET)
 * API: https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%20TOTAL%20MARKET
 */
export async function getIndexStocks(indexName: string = "NIFTY TOTAL MARKET") {
    // Ensure indexName is a string to avoid .replace errors
    const safeIndexName = String(indexName || "NIFTY TOTAL MARKET");
    const cacheKey = `nse:indexStocks:${safeIndexName.replace(/\s+/g, '_')}`;
    const cached = staticCache.get(cacheKey);
    if (cached) return cached;

    const candidateIndexes = (() => {
        const primary = safeIndexName.trim();
        const list = [primary];
        // "NIFTY TOTAL MARKET" has historically been the broad-universe index, but
        // NSE endpoint availability/name handling can vary (prod observed 404).
        // Fall back to a large-cap/broad index to keep market-data sync resilient.
        if (primary.toUpperCase() === "NIFTY TOTAL MARKET") {
            list.push("NIFTY 500", "NIFTY TOTAL MKT");
        }
        const envFallback = process.env.MARKET_DATA_INDEX_FALLBACK;
        if (envFallback) {
            for (const part of envFallback.split(",")) {
                const v = part.trim();
                if (v) list.push(v);
            }
        }
        return [...new Set(list.filter(Boolean))];
    })();

    if (typeof safeIndexName !== 'string' || safeIndexName.length === 0) {
        logger.error({ msg: 'Invalid indexName provided', indexName });
        return null;
    }

    let lastError: unknown = null;
    for (const candidate of candidateIndexes) {
        try {
            const encodedIndex = encodeURIComponent(candidate);
            const url = `https://www.nseindia.com/api/equity-stockIndices?index=${encodedIndex}`;

            logger.info({ msg: 'Fetching index stocks from NSE', index: candidate, requestedIndex: safeIndexName });

            const data = await nseFetch(url) as any;

            // Response format: { name, advance, timestamp, data: [...] }
            // The first item in data array is the index itself, rest are stocks
            const stocksData = Array.isArray(data?.data) ? data.data : [];

            // Filter out the index itself (first item has symbol matching indexName)
            const stocks = stocksData.filter((item: any) =>
                item?.symbol && item.symbol !== candidate && item.symbol !== safeIndexName && item.series === 'EQ'
            );

            if (stocks.length === 0) {
                logger.warn({
                    msg: 'Index stocks fetch returned empty set',
                    index: candidate,
                    requestedIndex: safeIndexName,
                });
                continue;
            }

            // Cache for 1 hour under both requested and resolved index keys so
            // callers asking for the original name benefit from fallback resolution.
            const ttl = 3600;
            staticCache.set(cacheKey, stocks, ttl);
            const resolvedKey = `nse:indexStocks:${candidate.replace(/\s+/g, '_')}`;
            staticCache.set(resolvedKey, stocks, ttl);

            if (candidate !== safeIndexName) {
                logger.warn({
                    msg: 'Index stocks fallback succeeded',
                    requestedIndex: safeIndexName,
                    resolvedIndex: candidate,
                    count: stocks.length,
                });
            } else {
                logger.info({ msg: 'Index stocks fetched', index: safeIndexName, count: stocks.length });
            }
            return stocks;
        } catch (e) {
            lastError = e;
            logger.error({
                msg: 'Index stocks fetch error',
                index: candidate,
                requestedIndex: safeIndexName,
                error: e instanceof Error ? e.message : String(e),
            });
        }
    }

    if (lastError) {
        logger.error({ msg: 'Index stocks fetch failed for all candidates', index: safeIndexName, candidates: candidateIndexes, error: lastError });
    }
    return null;
}

/**
 * Sync stocks from NSE to local database
 */
export async function syncStocksToDatabase(indexName?: string) {
    try {
        let stocks: any[] = [];

        if (indexName) {
            // Fetch from specific index - getIndexStocks now returns just the stocks array
            const indexData = await getIndexStocks(indexName);
            stocks = Array.isArray(indexData) ? indexData : [];
        } else {
            // Fetch equity master
            const masterData = await getEquityMaster();
            stocks = masterData?.data || [];
        }

        if (stocks.length === 0) {
            return { success: false, message: "No stocks found from NSE" };
        }

        // Build clean stock data
        const stockData = stocks
            .map(stock => {
                const symbol = stock.symbol || stock.SYMBOL;
                if (!symbol) return null;
                const companyName = stock.meta?.companyName || stock.companyName || stock.company_name || stock.issuerName || "";
                const series = stock.series || stock.SERIES || "EQ";
                return { symbol, companyName, series };
            })
            .filter((s): s is { symbol: string; companyName: string; series: string } => s !== null);

        // Batch approach: createMany for all (skip existing), then updateMany for existing
        // This reduces 2000 individual upserts to ~21 queries (1 createMany + 20 updateMany batches)
        let synced = 0;
        let errors = 0;
        const BATCH_SIZE = 200;

        try {
            // Step 1: Insert all new symbols in one query (skip duplicates)
            synced = await prisma.orm.public.Symbol.createAndCount(
                stockData.map(s => ({
                    symbol: s.symbol,
                    companyName: s.companyName,
                    series: s.series,
                    isActive: true,
                })),
                { onConflict: 'skip' },
            );

            // Step 2: Find existing symbols that need updating
            const existingSymbols = await prisma.orm.public.Symbol
                .where((s) => s.symbol.in(stockData.map(sd => sd.symbol)))
                .select('symbol', 'companyName', 'series')
                .all();
            const existingMap = new Map(existingSymbols.map(s => [s.symbol, s]));

            // Step 3: Update existing symbols in batches
            for (let i = 0; i < stockData.length; i += BATCH_SIZE) {
                const batch = stockData.slice(i, i + BATCH_SIZE);
                const toUpdate = batch.filter(s => {
                    const existing = existingMap.get(s.symbol);
                    return existing && (existing.companyName !== s.companyName || existing.series !== s.series || !existing.series);
                });

                if (toUpdate.length > 0) {
                    await prisma.transaction(async (tx) => {
                        for (const s of toUpdate) {
                            await tx.orm.public.Symbol.where({ symbol: s.symbol }).update({
                                companyName: s.companyName,
                                series: s.series,
                                isActive: true,
                                updatedAt: new Date(),
                            });
                        }
                    });
                }
            }

            logger.info({ msg: 'Stocks synced to database', indexName, synced, errors: 0, total: stocks.length });
            return { success: true, synced, errors: 0, total: stocks.length };
        } catch (e) {
            logger.error({ msg: 'Stock sync batch error', error: e });
            // Fallback: fall through to return what we have
            return { success: true, synced, errors: stockData.length - synced, total: stocks.length };
        }
    } catch (e) {
        logger.error({ msg: 'Stock sync error', error: e });
        return { success: false, message: String(e) };
    }
}
