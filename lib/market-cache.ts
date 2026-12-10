// lib/market-cache.ts - Smart caching service for NSE data
import prisma from "@/lib/prisma";
import { isMarketOpen, getMillisecondsUntilNextMarketOpen, getRecommendedTTL } from "@/lib/market-hours";
import logger from "@/lib/logger";
import cache from "@/lib/cache";
import { isNseCooldownActive, NseRateLimitedError } from "@/lib/services/nseRateGuard";
import { isPlanLimitBreakerOpen, isBenignUniqueConflict } from "@/lib/db-utils";
import { getSqliteFallback } from "@/lib/sqlite";

export type DataType = 
  | "corporate_actions" 
  | "announcements" 
  | "insider_trading" 
  | "block_deals" 
  | "bulk_deals" 
  | "short_selling" 
  | "gainers" 
  | "losers" 
  | "most_active"
  | "advance_decline"
  | "corporate_events"
  | "financial_results";

interface CacheOptions {
  dataType: DataType;
  indexName?: string;
  nseLastModified?: Date | null;
  ttlSecondsOpen?: number;  // TTL when market is open
  ttlSecondsClosed?: number; // TTL when market is closed
}

interface GetOrFetchResult<T> {
  data: T;
  source: "nse" | "db" | "cache";
  needsRefresh: boolean;
  lastSyncedAt: Date | null;
}

/**
 * Generate a unique cache key for the data type and index
 */
export function generateCacheKey(dataType: DataType, indexName?: string): string {
  // Ensure indexName is a string before calling .replace()
  if (typeof indexName === 'string' && indexName.length > 0) {
    return `${dataType}_${indexName.replace(/\s+/g, "_").toUpperCase()}`;
  }
  return dataType;
}

/**
 * Calculate the next sync time based on market status
 */
function calculateNextSync(marketOpen: boolean, ttlSecondsOpen: number, ttlSecondsClosed: number): Date {
  const now = new Date();
  const ttl = marketOpen ? ttlSecondsOpen : ttlSecondsClosed;
  
  // If market is open, sync more frequently
  // If market is closed, sync next time market opens
  if (marketOpen) {
    return new Date(now.getTime() + ttlSecondsOpen * 1000);
  } else {
    // Return time until next market open
    const msUntilOpen = getMillisecondsUntilNextMarketOpen();
    return new Date(now.getTime() + msUntilOpen);
  }
}

/**
 * Check if cache needs refresh based on market hours
 */
export function needsCacheRefresh(
  lastSyncedAt: Date | null, 
  nextSyncAt: Date | null, 
  marketOpen: boolean
): boolean {
  const now = new Date();
  
  // No cache exists
  if (!lastSyncedAt) return true;
  
  // Next sync time is set and has passed
  if (nextSyncAt && now >= nextSyncAt) return true;
  
  // Market just opened - refresh if last sync was before market opened today
  if (marketOpen) {
    const today = now.toISOString().split("T")[0];
    const lastSyncDate = lastSyncedAt.toISOString().split("T")[0];
    
    // If last sync was yesterday or earlier, refresh
    if (lastSyncDate < today) return true;
  }
  
  return false;
}

/**
 * Get cached data or fetch from NSE if needed
 * This is the main entry point for smart caching
 *
 * Fetch policy (widened scope — used by ALL non-backtest NSE fetches):
 *   1. In-memory cache (NodeCache) first   — 0 DB ops on hit
 *   2. MarketCache DB table                 — 1 DB read, persistent across
 *      process restarts
 *   3. NSE live                             — 1 NSE call, then DB upsert
 *      (keeps the persistent cache in sync) + memory populate
 */
export async function getOrFetchNseData<T>(
  fetchFromNse: () => Promise<T>,
  options: CacheOptions
): Promise<GetOrFetchResult<T>> {
  const { dataType, indexName, nseLastModified, ttlSecondsOpen = 600, ttlSecondsClosed = 7200 } = options;

  const cacheKey = generateCacheKey(dataType, indexName);
  const marketOpen = isMarketOpen();
  const memKey = `mc:${cacheKey}`;
  // Memory TTL mirrors the DB freshness window (seconds for NodeCache)
  const memTtl = marketOpen ? ttlSecondsOpen : ttlSecondsClosed;

  try {
    // 1) In-memory front layer — avoids a DB read on every request
    const memCached = cache.get<{ data: T; lastSyncedAt: Date }>(memKey);
    if (memCached) {
      logger.debug({ msg: "MarketCache: Serving from memory", cacheKey });
      return {
        data: memCached.data,
        source: "cache",
        needsRefresh: false,
        lastSyncedAt: memCached.lastSyncedAt
      };
    }

    // v3.39.x hold-proof: when the 200k/mo breaker is OPEN, skip the Prisma
    // MarketCache read entirely (zero ops) and serve from the SQLITE mirror.
    // This makes all 14 analytics tabs (gainers/losers/mostActive/advanceDecline/corporateEvents/insider/blockBulk/Short)
    // stay servable during the 202k hold + cold Netlify start with zero Prisma.
    if (isPlanLimitBreakerOpen()) {
      const sqlite = getSqliteFallback();
      if (sqlite?.isReady()) {
        const sqliteRow = sqlite.getMarketCache(cacheKey);
        if (sqliteRow) {
          const lastSyncedAt = sqliteRow.last_synced_at ? new Date(sqliteRow.last_synced_at as string) : (sqliteRow.lastSyncedAt ? new Date(sqliteRow.lastSyncedAt as string) : null);
          // sqlite.getMarketCache already JSON-parses the `data` TEXT column
          const sqliteData = (sqliteRow.data as T) ?? (sqliteRow as unknown as T);
          if (lastSyncedAt) cache.set(memKey, { data: sqliteData, lastSyncedAt }, memTtl);
          logger.debug({ msg: "MarketCache: Serving from SQLITE mirror (breaker open)", cacheKey });
          return {
            data: sqliteData,
            source: "db",
            needsRefresh: true,
            lastSyncedAt,
          };
        }
      }
      // No SQLITE -> fall through to NSE-direct (no DB upsert when breaker open, see below)
    }

    // 2) Persistent DB cache (edge-cached: hot market reads, 5 min TTL) — skipped when breaker open (zero Prisma ops, SQLITE already checked above)
    let cached: { data: unknown; lastSyncedAt: Date; nextSyncAt: Date | null } | null = null;
    let lastSyncedAt: Date | null = null;
    let nextSyncAt: Date | null = null;
    let shouldRefresh = true;
    if (!isPlanLimitBreakerOpen()) {
      cached = await prisma.orm.public.MarketCache.first({ cacheKey });
      lastSyncedAt = cached?.lastSyncedAt || null;
      nextSyncAt = cached?.nextSyncAt || null;
      shouldRefresh = needsCacheRefresh(lastSyncedAt, nextSyncAt, marketOpen);
      if (!shouldRefresh && cached) {
        logger.debug({
          msg: "MarketCache: Serving from DB",
          cacheKey,
          lastSyncedAt,
          marketOpen
        });
        cache.set(memKey, { data: cached.data as T, lastSyncedAt: cached.lastSyncedAt }, memTtl);
        return {
          data: cached.data as T,
          source: "db",
          needsRefresh: false,
          lastSyncedAt
        };
      }
    } else {
      // Breaker open: DB read skipped (zero ops). SQLITE already probed above; miss → NSE-direct below.
      shouldRefresh = true;
    }

    // 3) Need to refresh - fetch from NSE
    logger.info({
      msg: "MarketCache: Fetching from NSE",
      cacheKey,
      marketOpen,
      reason: !cached ? "no_cache" : "needs_refresh"
    });

    try {
      // Rate-guard: fail-fast during cooldown — serve stale DB / memory
      if (isNseCooldownActive()) {
        logger.warn({ msg: "MarketCache: NSE cooldown active, serving from DB", cacheKey });
        if (cached) {
          cache.set(memKey, { data: cached.data as T, lastSyncedAt: cached.lastSyncedAt }, memTtl);
          return { data: cached.data as T, source: "db" as const, needsRefresh: true, lastSyncedAt: cached.lastSyncedAt };
        }
        throw new NseRateLimitedError("cooldown");
      }
      const nseData = await fetchFromNse();

      // Calculate next sync time
      const nextSync = calculateNextSync(marketOpen, ttlSecondsOpen, ttlSecondsClosed);

      // v3.39.x hold-proof: when breaker open, skip Prisma upsert (zero ops) and write to SQLITE mirror + memory
      if (isPlanLimitBreakerOpen()) {
        const sqlite = getSqliteFallback();
        const now = new Date();
        if (sqlite?.isReady()) {
          sqlite.upsertMarketCache({
            cacheKey,
            dataType,
            indexName: indexName || null,
            data: nseData as any,
            recordCount: Array.isArray(nseData) ? nseData.length : 1,
            nseLastModified: nseLastModified || null,
            lastSyncedAt: now,
            nextSyncAt: nextSync,
            marketStatus: marketOpen ? "open" : "closed",
            syncStatus: "idle",
            syncError: null,
          });
        }
        cache.set(memKey, { data: nseData as T, lastSyncedAt: now }, memTtl);
        return {
          data: nseData as T,
          source: "nse",
          needsRefresh: false,
          lastSyncedAt: now,
        };
      }

      // Upsert the cache (Prisma path, breaker closed)
      // shortcut: read-then-write, upgrade once conflictOn types non-PK unique constraints
      const cachePayload = {
        data: nseData as any,
        recordCount: Array.isArray(nseData) ? nseData.length : 1,
        lastSyncedAt: new Date(),
        nextSyncAt: nextSync,
        marketStatus: marketOpen ? "open" : "closed",
        syncStatus: "idle",
      };
      const cacheCreate = {
        cacheKey,
        dataType,
        indexName: indexName || null,
        nseLastModified: nseLastModified || null,
        ...cachePayload,
      };
      const cacheUpdate = {
        ...cachePayload,
        nseLastModified: nseLastModified || undefined,
        syncError: null,
      };
      const writeCache = async () => {
        const existing = cached ?? (await prisma.orm.public.MarketCache.first({ cacheKey }));
        if (existing) return prisma.orm.public.MarketCache.where({ cacheKey }).update(cacheUpdate);
        try {
          return await prisma.orm.public.MarketCache.create(cacheCreate);
        } catch (e) {
          // A concurrent request inserted the same cacheKey first.
          if (!isBenignUniqueConflict(e)) throw e;
          return prisma.orm.public.MarketCache.where({ cacheKey }).update(cacheUpdate);
        }
      };
      const updatedCache = await writeCache();
      const syncedAt = updatedCache?.lastSyncedAt ?? cachePayload.lastSyncedAt;

      // Sync fresh data into memory too
      cache.set(memKey, { data: nseData as T, lastSyncedAt: syncedAt }, memTtl);

      return {
        data: nseData as T,
        source: "nse",
        needsRefresh: false,
        lastSyncedAt: syncedAt
      };
    } catch (nseError) {
      if (nseError instanceof NseRateLimitedError) {
        logger.warn({ msg: "MarketCache: NSE rate guard active, serving from DB", cacheKey, kind: nseError.kind });
      } else {
        logger.error({
          msg: "MarketCache: NSE fetch failed, serving from DB if available",
          cacheKey,
          error: nseError
        });
      }

      // If NSE fails but we have cached data, return it
      if (cached) {
        cache.set(memKey, { data: cached.data as T, lastSyncedAt: cached.lastSyncedAt }, memTtl);
        return {
          data: cached.data as T,
          source: "db",
          needsRefresh: true,
          lastSyncedAt: cached.lastSyncedAt
        };
      }
      // v3.39.x hold-proof: when breaker open and Prisma cache is empty, try SQLITE stale
      if (isPlanLimitBreakerOpen()) {
        const sqlite = getSqliteFallback();
        if (sqlite?.isReady()) {
          const sqliteRow = sqlite.getMarketCache(cacheKey);
          if (sqliteRow) {
            const lastSyncedAt = sqliteRow.last_synced_at ? new Date(sqliteRow.last_synced_at as string) : (sqliteRow.lastSyncedAt ? new Date(sqliteRow.lastSyncedAt as string) : null);
            const sqliteData = sqliteRow.data as T;
            if (lastSyncedAt) cache.set(memKey, { data: sqliteData, lastSyncedAt }, memTtl);
            return {
              data: sqliteData,
              source: "db" as const,
              needsRefresh: true,
              lastSyncedAt,
            };
          }
        }
      }

      // No cache and NSE failed - rethrow
      throw nseError;
    }
  } catch (error) {
    logger.error({
      msg: "MarketCache: Error in getOrFetch",
      cacheKey,
      error
    });
    throw error;
  }
}

/**
 * Force refresh cache from NSE
 */
export async function forceRefreshCache<T>(
  fetchFromNse: () => Promise<T>,
  dataType: DataType,
  indexName?: string,
  nseLastModified?: Date | null
): Promise<GetOrFetchResult<T>> {
  const cacheKey = generateCacheKey(dataType, indexName);
  const marketOpen = isMarketOpen();
  const memKey = `mc:${cacheKey}`;
  const memTtl = marketOpen ? 300 : 3600;

  logger.info({ msg: "MarketCache: Force refreshing", cacheKey });

  const nseData = await fetchFromNse();
  const nextSync = calculateNextSync(marketOpen, 300, 3600);

  // shortcut: read-then-write, upgrade once conflictOn types non-PK unique constraints
  const cachePayload = {
    data: nseData as any,
    recordCount: Array.isArray(nseData) ? nseData.length : 1,
    lastSyncedAt: new Date(),
    nextSyncAt: nextSync,
    marketStatus: marketOpen ? "open" : "closed",
    syncStatus: "idle",
  };
  const cacheCreate = {
    cacheKey,
    dataType,
    indexName: indexName || null,
    nseLastModified: nseLastModified || null,
    ...cachePayload,
  };
  const cacheUpdate = {
    ...cachePayload,
    nseLastModified: nseLastModified || undefined,
    syncError: null,
  };
  const existing = await prisma.orm.public.MarketCache.first({ cacheKey });
  let updatedCache;
  if (existing) {
    updatedCache = await prisma.orm.public.MarketCache.where({ cacheKey }).update(cacheUpdate);
  } else {
    try {
      updatedCache = await prisma.orm.public.MarketCache.create(cacheCreate);
    } catch (e) {
      // A concurrent request inserted the same cacheKey first.
      if (!isBenignUniqueConflict(e)) throw e;
      updatedCache = await prisma.orm.public.MarketCache.where({ cacheKey }).update(cacheUpdate);
    }
  }
  const syncedAt = updatedCache?.lastSyncedAt ?? cachePayload.lastSyncedAt;

  // Sync fresh data into memory too
  cache.set(memKey, { data: nseData as T, lastSyncedAt: syncedAt }, memTtl);

  return {
    data: nseData as T,
    source: "nse",
    needsRefresh: false,
    lastSyncedAt: syncedAt
  };
}

/**
 * Get cache status for monitoring
 */
export async function getCacheStatus(dataType?: DataType): Promise<any> {
  let query = prisma.orm.public.MarketCache;
  if (dataType) query = query.where({ dataType });

  const caches = await query
    .orderBy((c) => c.lastSyncedAt.desc())
    .all();
  
  return caches.map(c => ({
    cacheKey: c.cacheKey,
    dataType: c.dataType,
    indexName: c.indexName,
    recordCount: c.recordCount,
    lastSyncedAt: c.lastSyncedAt,
    nextSyncAt: c.nextSyncAt,
    marketStatus: c.marketStatus,
    syncStatus: c.syncStatus
  }));
}

/**
 * Clear specific cache or all caches
 * Also clears the matching in-memory front-layer entries.
 */
export async function clearCache(cacheKey?: string, dataType?: DataType): Promise<number> {
  if (cacheKey) {
    await prisma.orm.public.MarketCache.where({ cacheKey }).delete();
    cache.del(`mc:${cacheKey}`);
    return 1;
  }

  if (dataType) {
    const removed = await prisma.orm.public.MarketCache.where({ dataType }).deleteAndCount();
    // Clear any memory entries for this data type
    for (const key of cache.keys()) {
      if (key.startsWith(`mc:${dataType}_`)) {
        cache.del(key);
      }
    }
    return removed;
  }

  // Clear all
  const removed = await prisma.orm.public.MarketCache.where({}).deleteAndCount();
  for (const key of cache.keys()) {
    if (key.startsWith("mc:")) {
      cache.del(key);
    }
  }
  return removed;
}
