"use client";

import useSWR from "swr";
import Link from "next/link";

interface MarketWatchItem {
  symbol: string;
  recommendation: string;
  targetPrice: string | null;
  analysis: string | null;
  imageUrl: string | null;
  updatedAt: string;
}

const fetcher = (url: string) => fetch(url).then((res) => res.json());

function recommendationColor(rec: string): string {
  switch (rec) {
    case "BUY":
    case "ACCUMULATE":
      return "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300";
    case "SELL":
      return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300";
    case "HOLD":
    case "NEUTRAL":
      return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300";
    default:
      return "bg-gray-100 text-gray-800 dark:bg-slate-800 dark:text-slate-300";
  }
}

export default function MarketWatchWidget() {
  const { data, error, isLoading, mutate } = useSWR<{ items: MarketWatchItem[] }>(
    "/api/market-watch",
    fetcher,
    { refreshInterval: 60000, shouldRetryOnError: false },
  );

  const items = data?.items ?? [];

  return (
    <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 overflow-hidden flex flex-col">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-950 flex items-center justify-between gap-2">
        <h3 className="font-bold text-base text-gray-900 dark:text-white flex items-center gap-2">
          📈 Market Watch
        </h3>
        <Link
          href="/admin/recommendations"
          className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
        >
          Manage →
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-slate-800 max-h-80">
        {isLoading && (
          <div className="p-4 space-y-3 animate-pulse">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-12 bg-gray-100 dark:bg-slate-800 rounded" />
            ))}
          </div>
        )}

        {!isLoading && error && (
          <div className="p-6 text-center text-sm">
            <p className="text-red-600 dark:text-red-400">Could not load market watch.</p>
            <button
              onClick={() => mutate()}
              className="mt-2 text-blue-600 dark:text-blue-400 hover:underline font-medium"
            >
              Retry
            </button>
          </div>
        )}

        {!isLoading && !error && items.length === 0 && (
          <div className="p-6 text-center text-gray-400 dark:text-slate-500 text-sm">
            No market watch items published yet.
          </div>
        )}

        {items.map((item) => (
          <div
            key={`${item.symbol}-${item.updatedAt}`}
            className="px-4 py-3 hover:bg-gray-50 dark:hover:bg-slate-800/60 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold text-sm text-blue-600 dark:text-blue-400">{item.symbol}</span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${recommendationColor(item.recommendation)}`}
                >
                  {item.recommendation}
                </span>
              </div>
              {item.targetPrice != null && (
                <span className="text-sm font-bold text-gray-900 dark:text-white whitespace-nowrap">
                  Target ₹{item.targetPrice}
                </span>
              )}
            </div>
            {item.analysis && (
              <p className="mt-1 text-xs text-gray-500 dark:text-slate-400 line-clamp-2">{item.analysis}</p>
            )}
            <p className="mt-1 text-[10px] uppercase tracking-wide text-gray-400 dark:text-slate-600">
              Published by admin · {new Date(item.updatedAt).toLocaleDateString()}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
