"use client";

// Spec 54 T5: Swing prediction surface. Reuses the public performance list
// (scope=swing) for top predictions, frequent stop-loss symbols and the full
// signals table with its server-provided columns.
import { useMemo, useState } from "react";
import { formatDate, formatMoney, formatSignedPct, useApiRaw } from "./api";

interface PerfColumn {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  sortable?: boolean;
}

interface PerfItem {
  id: string;
  symbol: string;
  status: string;
  [key: string]: unknown;
}

interface PerfResponse {
  success?: boolean;
  error?: string;
  items: PerfItem[];
  total: number;
  columns: PerfColumn[];
}

const PAGE_SIZE = 25;
const STOP_SAMPLE = 200;

const STATUS_LABEL: Record<string, string> = {
  active: "Tracking",
  tracking: "Tracking",
  target_achieved: "Target hit",
  stop_loss_hit: "Stop hit",
  expired: "Expired",
  closed: "Closed",
  superseded: "Superseded",
};

function statusPill(status: string) {
  const tone =
    status === "target_achieved"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300"
      : status === "stop_loss_hit"
        ? "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300"
        : status === "expired" || status === "closed"
          ? "bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-gray-300"
          : "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300";
  return (
    <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${tone}`}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function num(value: unknown): number | null {
  const n = value == null ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
}

function cell(item: PerfItem, key: string) {
  const value = item[key];
  switch (key) {
    case "symbol":
      return (
        <a
          href={`/company/${encodeURIComponent(item.symbol)}`}
          className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
        >
          {item.symbol}
        </a>
      );
    case "status":
      return statusPill(item.status);
    case "entryPrice":
    case "currentPrice":
    case "targetPrice":
    case "stopLoss":
      return formatMoney(num(value));
    case "returnPercent":
      return formatSignedPct(num(value));
    case "confidence":
      return num(value) == null ? "—" : `${num(value)!.toFixed(1)}%`;
    case "aiRecommendation":
      return value == null ? "HOLD" : String(value);
    case "daysTracked":
      return value == null ? "—" : `${String(value)}d`;
    case "lastCheckedAt":
    case "createdAt":
      return formatDate(value == null ? null : String(value));
    case "reasoning": {
      const text = value == null ? "" : String(value);
      if (!text) return "—";
      return (
        <details>
          <summary className="cursor-pointer text-blue-600 dark:text-blue-400 text-xs">Reasoning</summary>
          <p className="mt-1 max-w-xs whitespace-normal text-xs">{text}</p>
        </details>
      );
    }
    default:
      return value == null || value === "" ? "—" : String(value);
  }
}

function PanelError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3">
      <p className="text-sm text-red-700 dark:text-red-300">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700"
      >
        Retry
      </button>
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div aria-busy="true" className="space-y-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-6 rounded bg-gray-100 dark:bg-slate-700 animate-pulse" />
      ))}
    </div>
  );
}

export default function SwingSection() {
  const [page, setPage] = useState(0);

  const top = useApiRaw<PerfResponse>(
    "/api/recommendations/performance?scope=swing&status=active&sort=confidence&order=desc&limit=5",
  );
  const stops = useApiRaw<PerfResponse>(
    `/api/recommendations/performance?scope=swing&status=stop_loss_hit&sort=createdAt&order=desc&limit=${STOP_SAMPLE}`,
  );
  const table = useApiRaw<PerfResponse>(
    `/api/recommendations/performance?scope=swing&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}&sort=createdAt&order=desc`,
  );

  const frequentStops = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of stops.data?.items ?? []) {
      counts.set(item.symbol, (counts.get(item.symbol) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [stops.data]);

  const columns = table.data?.columns ?? [];
  const rows = table.data?.items ?? [];
  const total = table.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <section
        aria-label="Swing top predictions"
        className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-3"
      >
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
          Top predictions <span className="font-normal text-gray-500 dark:text-gray-400">· active, by confidence</span>
        </h2>
        {top.loading && <PanelSkeleton />}
        {!top.loading && top.error && <PanelError message={`Could not load top predictions: ${top.error}`} onRetry={top.reload} />}
        {!top.loading && !top.error && (top.data?.items.length ?? 0) === 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">No active swing predictions.</p>
        )}
        {!top.loading && !top.error && (top.data?.items.length ?? 0) > 0 && (
          <ul className="divide-y divide-gray-100 dark:divide-slate-700">
            {top.data?.items.map((item) => (
              <li key={item.id} className="py-2 flex flex-wrap items-center gap-3 text-sm">
                <a
                  href={`/company/${encodeURIComponent(item.symbol)}`}
                  className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                >
                  {item.symbol}
                </a>
                {statusPill(item.status)}
                <span className="text-gray-500 dark:text-gray-400">
                  Confidence {num(item.confidence) == null ? "—" : `${num(item.confidence)!.toFixed(1)}%`}
                </span>
                <span className="text-gray-500 dark:text-gray-400">
                  Return {formatSignedPct(num(item.returnPercent))}
                </span>
                <span className="text-gray-500 dark:text-gray-400">
                  Target {formatMoney(num(item.targetPrice))} · Stop {formatMoney(num(item.stopLoss))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-label="Frequent stop-loss symbols"
        className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-3"
      >
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Most frequent stop-loss symbols</h2>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Counted from the latest {STOP_SAMPLE} stop-hit swing signals.
        </p>
        {stops.loading && <PanelSkeleton />}
        {!stops.loading && stops.error && <PanelError message={`Could not load stop hits: ${stops.error}`} onRetry={stops.reload} />}
        {!stops.loading && !stops.error && frequentStops.length === 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">No stop-hit signals recorded.</p>
        )}
        {!stops.loading && !stops.error && frequentStops.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {frequentStops.map(([symbol, count]) => (
              <li
                key={symbol}
                data-testid={`frequent-stop-${symbol}`}
                className="flex items-center gap-2 px-2 py-1 rounded-full border border-gray-200 dark:border-slate-600 text-sm"
              >
                <a
                  href={`/company/${encodeURIComponent(symbol)}`}
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  {symbol}
                </a>
                <span className="text-red-600 dark:text-red-400 font-semibold tabular-nums">{count}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-label="Swing signals table"
        className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-3"
      >
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Swing signals</h2>
        {table.loading && <PanelSkeleton />}
        {!table.loading && table.error && <PanelError message={`Could not load swing signals: ${table.error}`} onRetry={table.reload} />}
        {!table.loading && !table.error && rows.length === 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">No swing signals yet.</p>
        )}
        {!table.loading && !table.error && rows.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <caption className="sr-only">Swing signals with the performance columns</caption>
                <thead>
                  <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                    {columns.map((column) => (
                      <th key={column.key} scope="col" className="py-1 pr-3 font-medium whitespace-nowrap">
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="text-gray-900 dark:text-white">
                  {rows.map((item) => (
                    <tr key={item.id} className="border-t border-gray-100 dark:border-slate-700/60 align-top">
                      {columns.map((column) => (
                        <td key={column.key} className="py-1.5 pr-3 whitespace-nowrap">
                          {cell(item, column.key)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
              <span>{total} signals</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage(Math.max(0, page - 1))}
                  disabled={page === 0}
                  className="px-2 py-1 rounded border border-gray-300 dark:border-slate-600 disabled:opacity-40"
                >
                  ← Prev
                </button>
                <span>
                  Page {page + 1} of {pages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage(page + 1)}
                  disabled={page + 1 >= pages}
                  className="px-2 py-1 rounded border border-gray-300 dark:border-slate-600 disabled:opacity-40"
                >
                  Next →
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
