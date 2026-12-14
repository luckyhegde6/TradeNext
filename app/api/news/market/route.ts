import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { nseFetch } from '@/lib/nse-client';
import { isDbUnavailableError } from '@/lib/db-utils';
import cache from '@/lib/cache';
import logger from '@/lib/logger';
import { fetchMarketRss, type RssItem } from '@/lib/services/news/rss';

interface NewsItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
  symbol?: string;
}

const CACHE_KEY_INDIA = 'market_news_india';
const CACHE_KEY_GLOBAL = 'market_news_global';
const CACHE_DURATION_8HOURS = 8 * 60 * 60 * 1000;

async function getNseAnnouncements(): Promise<NewsItem[]> {
  try {
    const announcements = await nseFetch('/api/corporate-announcements?index=equities&from=0');

    if (!announcements || !Array.isArray(announcements)) {
      return [];
    }

    return announcements.slice(0, 20).map((item: Record<string, unknown>) => ({
      id: String(item.seq_id || Math.random()),
      title: `${item.symbol}: ${item.desc}` || `${item.companyName} - ${item.desc}`,
      summary: String(item.attchmntText || item.desc || ''),
      source: 'NSE',
      url: String(item.attchmntFile || 'https://www.nseindia.com/api/corporate-announcements'),
      publishedAt: String(item.an_dt || new Date().toISOString()),
      symbol: item.symbol ? String(item.symbol) : undefined,
    }));
  } catch (error) {
    logger.warn({ msg: 'NewsMarket: NSE announcements unavailable', error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

function rssToNews(items: RssItem[]): NewsItem[] {
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    source: item.source,
    url: item.url,
    publishedAt: item.publishedAt,
  }));
}

/** Dedupe by URL (RSS partners re-publish the same story), newest first, bounded. */
function mergeNews(items: NewsItem[]): NewsItem[] {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = (item.url || item.id || item.title).trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return unique
    .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
    .slice(0, 60);
}

async function getIndiaNews(): Promise<NewsItem[]> {
  // RSS partners and NSE announcements are independent; one failing never
  // removes the other. No fabricated headlines: real items or an empty list.
  const [announcements, rss] = await Promise.all([
    getNseAnnouncements(),
    fetchMarketRss(),
  ]);
  return mergeNews([...rssToNews(rss), ...announcements]);
}


async function getGlobalNews(): Promise<NewsItem[]> {
  try {
    const response = await fetch(
      'https://news-mediator.tradingview.com/public/news-flow/v2/news?filter=lang%3Aen&filter=market%3Abond%2Ccorp_bond%2Ccrypto%2Ceconomic%2Cetf%2Cforex%2Cfutures%2Cindex%2Cstock&client=overview&streaming=false&user_prostatus=non_pro',
      {
        headers: {
          'Accept': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch TradingView news');
    }

    const data = await response.json() as { results?: Array<{
      id: string;
      title: string;
      published: number;
      source: string;
      url: string;
      symbols?: Array<{ name: string }>;
    }> };

    if (!data.results || !Array.isArray(data.results)) {
      return [];
    }

    return data.results.slice(0, 20).map((item) => ({
      id: item.id,
      title: item.title || 'No title',
      summary: item.title || '',
      source: item.source || 'TradingView',
      url: `https://in.tradingview.com/news/${item.id}`,
      publishedAt: new Date(item.published * 1000).toISOString(),
      symbol: item.symbols && item.symbols.length > 0 ? item.symbols[0].name : undefined,
    }));
  } catch (error) {
    logger.warn({ msg: 'NewsMarket: TradingView news unavailable', error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

export const dynamic = 'force-dynamic';

// Cache for 5 minutes, stale allowed until 1 hour
const CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=3600';
const MEMORY_CACHE_KEY = 'market_news_all';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const type = searchParams.get('type') || 'all';
  const force = searchParams.get('force') === 'true';

  try {
    let indiaNews: NewsItem[] = [];
    let globalNews: NewsItem[] = [];

    // Try DB cache — gracefully skip if DB unavailable
    let dbAvailable = true;
    let cachedIndia: { payload: unknown; capturedAt: Date; id: string } | null = null;
    let cachedGlobal: { payload: unknown; capturedAt: Date; id: string } | null = null;
    try {
      [cachedIndia, cachedGlobal] = await Promise.all([
        prisma.orm.public.MarketSnapshot.where({ type: 'news_india' }).orderBy((s) => s.capturedAt.desc()).first(),
        prisma.orm.public.MarketSnapshot.where({ type: 'news_global' }).orderBy((s) => s.capturedAt.desc()).first(),
      ]);
    } catch (dbErr) {
      dbAvailable = false;
      logger.warn({ msg: 'NewsMarket: DB unavailable, fetching fresh', error: dbErr instanceof Error ? dbErr.message : String(dbErr) });
    }

    const now = new Date().getTime();
    const oneHourAgo = now - (60 * 60 * 1000);

    const shouldFetchIndia = force || !cachedIndia ||
      new Date(cachedIndia.capturedAt).getTime() < oneHourAgo;
    const shouldFetchGlobal = force || !cachedGlobal ||
      new Date(cachedGlobal.capturedAt).getTime() < oneHourAgo;

    if (shouldFetchIndia) {
      indiaNews = await getIndiaNews();
      // Fire-and-forget DB write
      if (dbAvailable) {
        prisma.orm.public.MarketSnapshot.upsert({
          conflictOn: { id: cachedIndia?.id || 'news_india' },
          update: { payload: JSON.parse(JSON.stringify({ news: indiaNews })), capturedAt: new Date() },
          create: { id: 'news_india', type: 'news_india', payload: JSON.parse(JSON.stringify({ news: indiaNews })) },
        }).catch(() => {});
      }
    } else if (cachedIndia?.payload) {
      indiaNews = (cachedIndia.payload as { news?: NewsItem[] })?.news || [];
    }

    if (shouldFetchGlobal) {
      globalNews = await getGlobalNews();
      if (dbAvailable) {
        prisma.orm.public.MarketSnapshot.upsert({
          conflictOn: { id: cachedGlobal?.id || 'news_global' },
          update: { payload: JSON.parse(JSON.stringify({ news: globalNews })), capturedAt: new Date() },
          create: { id: 'news_global', type: 'news_global', payload: JSON.parse(JSON.stringify({ news: globalNews })) },
        }).catch(() => {});
      }
    } else if (cachedGlobal?.payload) {
      globalNews = (cachedGlobal.payload as { news?: NewsItem[] })?.news || [];
    }

    // Store in memory cache for fallback
    const result = { india: indiaNews, global: globalNews };
    cache.set(MEMORY_CACHE_KEY, result, 300);

    if (type === 'india') {
      return NextResponse.json({ news: indiaNews }, { headers: { 'Cache-Control': CACHE_CONTROL } });
    }
    if (type === 'global') {
      return NextResponse.json({ news: globalNews }, { headers: { 'Cache-Control': CACHE_CONTROL } });
    }

    return NextResponse.json(result, { headers: { 'Cache-Control': CACHE_CONTROL } });
  } catch (error) {
    // Graceful fallback: memory cache → empty
    const cached = cache.get<{ india: NewsItem[]; global: NewsItem[] }>(MEMORY_CACHE_KEY);
    if (cached) {
      logger.warn({ msg: 'NewsMarket: serving from memory cache after error' });
      if (type === 'india') return NextResponse.json({ news: cached.india }, { headers: { 'Cache-Control': CACHE_CONTROL } });
      if (type === 'global') return NextResponse.json({ news: cached.global }, { headers: { 'Cache-Control': CACHE_CONTROL } });
      return NextResponse.json(cached, { headers: { 'Cache-Control': CACHE_CONTROL } });
    }
    logger.error({ msg: 'NewsMarket: total failure', error: error instanceof Error ? error.message : String(error) });
    const empty = { india: [], global: [] };
    if (type === 'india') return NextResponse.json({ news: [] }, { headers: { 'Cache-Control': CACHE_CONTROL } });
    if (type === 'global') return NextResponse.json({ news: [] }, { headers: { 'Cache-Control': CACHE_CONTROL } });
    return NextResponse.json(empty, { headers: { 'Cache-Control': CACHE_CONTROL } });
  }
}
