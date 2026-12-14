"use client";

import useSWR from "swr";
import { getNseScrip } from "@/lib/services/nseScripList";

const fetcher = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
};

const REFRESH_INTERVAL_MS = 30000;
const NEWS_REFRESH_INTERVAL_MS = 120000;
const MOVERS_PER_LIST = 8;

interface MoverRow {
  symbol: string;
  ltp?: number;
  pChange?: number;
  change?: number;
  previousClose?: number;
}

interface MoverResponse {
  data?: MoverRow[];
  stale?: boolean;
}

interface IndexQuote {
  indexName?: string;
  lastPrice?: string;
  change?: string;
  pChange?: string;
  marketStatus?: string;
}

interface NewsItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
}

interface NewsResponse {
  india?: NewsItem[];
  global?: NewsItem[];
}

const toNumber = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
};

const formatPrice = (value: number): string =>
  value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const signedPercent = (value: number): string =>
  `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

const direction = (value: number): "up" | "down" | "flat" =>
  value > 0 ? "up" : value < 0 ? "down" : "flat";

const directionTone = (value: number): string =>
  value > 0
    ? "text-emerald-600 dark:text-emerald-400"
    : value < 0
      ? "text-red-600 dark:text-red-400"
      : "text-gray-500 dark:text-slate-400";

const directionArrow = (value: number): string =>
  value > 0 ? "▲" : value < 0 ? "▼" : "•";

/** NSE technical charting deep link (symbol + series); indicator/timeframe cannot be preset. */
export function nseChartUrl(symbol: string, series?: string): string {
  return `https://charting.nseindia.in/?symbol=${encodeURIComponent(`${symbol}-${series || "EQ"}`)}`;
}

function timeAgo(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function RowSkeleton() {
  return (
    <div className="space-y-2" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-10 animate-pulse rounded bg-gray-100 motion-reduce:animate-none dark:bg-slate-800" />
      ))}
    </div>
  );
}

function PanelError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/40 dark:bg-red-950/20 dark:text-red-400">
      <p>{message}</p>
      <button type="button" onClick={onRetry} className="mt-2 text-xs font-semibold underline">
        Retry
      </button>
    </div>
  );
}

function PanelEmpty({ message }: { message: string }) {
  return <p className="py-4 text-sm text-gray-500 dark:text-slate-400">{message}</p>;
}

function IndexQuoteHeader() {
  const { data, error, isLoading, mutate } = useSWR<IndexQuote | null>(
    "/api/nse/index/NIFTY%2050",
    fetcher,
    { refreshInterval: 60000 },
  );

  const price = toNumber(data?.lastPrice);
  const change = toNumber(data?.change);
  const pChange = toNumber(data?.pChange);

  return (
    <section aria-label="Index quote" className="border-b border-gray-200 pb-4 dark:border-slate-800">
      {isLoading ? (
        <div className="h-16 w-full max-w-md animate-pulse rounded bg-gray-100 motion-reduce:animate-none dark:bg-slate-800" />
      ) : error ? (
        <PanelError message="Could not load the NIFTY 50 quote." onRetry={() => mutate()} />
      ) : !data || data.lastPrice === undefined ? (
        <PanelEmpty message="NIFTY 50 quote is unavailable right now." />
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">
              {data.indexName || "NIFTY 50"}
            </h1>
            <div className="mt-1 flex flex-wrap items-baseline gap-3 tabular-nums">
              <span className="text-3xl font-semibold text-gray-900 dark:text-white">
                {formatPrice(price)}
              </span>
              <span className={`text-sm font-semibold ${directionTone(pChange)}`}>
                <span aria-hidden="true">{directionArrow(pChange)}</span>{" "}
                {change > 0 ? "+" : ""}
                {change.toFixed(2)} ({signedPercent(pChange)})
              </span>
            </div>
          </div>
          {data.marketStatus && (
            <span className="text-xs text-gray-500 dark:text-slate-400">{data.marketStatus}</span>
          )}
        </div>
      )}
    </section>
  );
}

function MoverRowItem({ row }: { row: MoverRow }) {
  const scrip = getNseScrip(row.symbol);
  const price = toNumber(row.ltp);
  const previousClose = toNumber(row.previousClose);
  const pChange =
    row.pChange !== undefined
      ? toNumber(row.pChange)
      : previousClose > 0
        ? (toNumber(row.change) / previousClose) * 100
        : 0;

  return (
    <li className="flex items-center justify-between gap-3 border-b border-gray-100 py-2 last:border-0 dark:border-slate-800">
      <div className="min-w-0">
        <a
          href={nseChartUrl(row.symbol, scrip?.series)}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm font-semibold text-gray-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
        >
          {row.symbol}
        </a>
        <p className="truncate text-xs text-gray-500 dark:text-slate-400">
          {scrip?.companyName ?? row.symbol}
        </p>
      </div>
      <div className="shrink-0 text-right tabular-nums">
        <div className="text-sm font-medium text-gray-900 dark:text-white">₹{formatPrice(price)}</div>
        <div className={`text-xs font-semibold ${directionTone(pChange)}`}>
          <span aria-hidden="true">{directionArrow(pChange)}</span>{" "}
          <span>{signedPercent(pChange)}</span>
        </div>
      </div>
    </li>
  );
}

function MoverSection({ title, api }: { title: string; api: string }) {
  const { data, error, isLoading, mutate } = useSWR<MoverResponse>(api, fetcher, {
    refreshInterval: REFRESH_INTERVAL_MS,
  });

  const rows = Array.isArray(data?.data) ? data.data.slice(0, MOVERS_PER_LIST) : [];
  const headingId = `mover-${api.split("/").pop()}`;

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold text-gray-900 dark:text-white">
          {title}
        </h2>
        {data?.stale && (
          <span className="text-[11px] text-amber-600 dark:text-amber-400">updating…</span>
        )}
      </div>

      {isLoading ? (
        <RowSkeleton />
      ) : error ? (
        <PanelError message={`Could not load ${title.toLowerCase()}.`} onRetry={() => mutate()} />
      ) : rows.length === 0 ? (
        <PanelEmpty message="No data right now." />
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-slate-800">
          {rows.map((row) => (
            <MoverRowItem key={row.symbol} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

function NewsRail() {
  const { data, error, isLoading, mutate } = useSWR<NewsResponse>("/api/news/market", fetcher, {
    refreshInterval: NEWS_REFRESH_INTERVAL_MS,
  });

  const items = (data?.india ?? []).slice(0, 8);

  return (
    <section aria-labelledby="market-news-heading">
      <h2 id="market-news-heading" className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">
        Market news
      </h2>

      {isLoading ? (
        <RowSkeleton />
      ) : error ? (
        <PanelError message="Could not load market news." onRetry={() => mutate()} />
      ) : items.length === 0 ? (
        <PanelEmpty message="No news stories available right now." />
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-slate-800">
          {items.map((item) => (
            <li key={item.id} className="py-2">
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block text-sm font-medium text-gray-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
              >
                {item.title}
              </a>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-slate-400">
                {item.source}
                {item.publishedAt && timeAgo(item.publishedAt) ? ` · ${timeAgo(item.publishedAt)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function MarketOverview() {
  return (
    <div className="space-y-6">
      <IndexQuoteHeader />

      <div className="grid gap-6 md:grid-cols-3">
        <MoverSection title="Most active" api="/api/nse/most-active" />
        <MoverSection title="Daily gainers" api="/api/nse/gainers" />
        <MoverSection title="Daily losers" api="/api/nse/losers" />
      </div>

      <NewsRail />
    </div>
  );
}
