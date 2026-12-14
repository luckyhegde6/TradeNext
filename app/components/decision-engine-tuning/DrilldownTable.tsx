"use client";

// Spec 54 T5: bounded, paginated detail table opened from a card or chart point.
import { useEffect, useState } from "react";
import type { DrilldownResponse, TuningScope } from "@/lib/services/decision-engine-tuning/types";
import { formatDate, formatMoney, formatSignedPct, useApiData } from "./api";

export interface DrilldownFilter {
  status?: string;
  from?: string;
  to?: string;
  label: string;
}

const PAGE_SIZE = 25;

const STATUS_LABEL: Record<string, string> = {
  active: "Tracking",
  tracking: "Tracking",
  target_achieved: "Target hit",
  stop_loss_hit: "Stop hit",
  expired: "Expired",
  closed: "Closed",
};

interface Props {
  scope: TuningScope;
  filter: DrilldownFilter;
  onClear: () => void;
}

export default function DrilldownTable({ scope, filter, onClear }: Props) {
  const [offset, setOffset] = useState(0);
  const filterKey = `${filter.status ?? ""}|${filter.from ?? ""}|${filter.to ?? ""}`;

  useEffect(() => {
    setOffset(0);
  }, [filterKey, scope]);

  const query = new URLSearchParams({ scope, limit: String(PAGE_SIZE), offset: String(offset) });
  if (filter.status) query.set("status", filter.status);
  if (filter.from) query.set("from", filter.from);
  if (filter.to) query.set("to", filter.to);

  const { data, loading, error, reload } = useApiData<DrilldownResponse>(
    `/api/admin/decision-engine-tuning/drilldown?${query.toString()}`,
  );

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <section
      aria-label="Drilldown"
      className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
          Drilldown <span className="font-normal text-gray-500 dark:text-gray-400">· {filter.label}</span>
        </h3>
        <button
          type="button"
          onClick={onClear}
          className="px-2 py-1 text-xs rounded border border-gray-300 dark:border-slate-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700"
        >
          Clear
        </button>
      </div>

      {loading && (
        <div aria-busy="true" data-testid="drilldown-loading" className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-6 rounded bg-gray-100 dark:bg-slate-700 animate-pulse" />
          ))}
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3">
          <p className="text-sm text-red-700 dark:text-red-300">Could not load drilldown: {error}</p>
          <button
            type="button"
            onClick={reload}
            className="mt-2 px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && data && data.rows.length === 0 && (
        <p className="text-sm text-gray-500 dark:text-gray-400">No rows match this filter.</p>
      )}

      {!loading && !error && data && data.rows.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <caption className="sr-only">Detailed rows for the selected scope and filter</caption>
              <thead>
                <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                  {["Symbol", "Status", "Entry", "Current", "Target", "Stop", "Return", "Conf.", "Mode", "Checked", "Created"].map((label) => (
                    <th key={label} scope="col" className="py-1 pr-3 font-medium whitespace-nowrap">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-gray-900 dark:text-white">
                {data.rows.map((row) => (
                  <tr key={row.id} className="border-t border-gray-100 dark:border-slate-700/60">
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      <a
                        href={`/company/${encodeURIComponent(row.symbol)}`}
                        className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                      >
                        {row.symbol}
                      </a>
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{STATUS_LABEL[row.status] ?? row.status}</td>
                    <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{formatMoney(row.entryPrice)}</td>
                    <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{formatMoney(row.currentPrice)}</td>
                    <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{formatMoney(row.targetPrice)}</td>
                    <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{formatMoney(row.stopLoss)}</td>
                    <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{formatSignedPct(row.returnPercent)}</td>
                    <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">
                      {row.confidence == null ? "—" : `${row.confidence.toFixed(1)}%`}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{row.analysisMode ?? "—"}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(row.lastCheckedAt)}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(row.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
            <span>
              Showing {offset + 1}–{offset + data.rows.length} of {data.total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0}
                className="px-2 py-1 rounded border border-gray-300 dark:border-slate-600 disabled:opacity-40"
              >
                ← Prev
              </button>
              <span>
                Page {page} of {pages}
              </span>
              <button
                type="button"
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={!data.hasMore}
                className="px-2 py-1 rounded border border-gray-300 dark:border-slate-600 disabled:opacity-40"
              >
                Next →
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
