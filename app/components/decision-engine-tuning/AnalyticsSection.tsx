"use client";

// Spec 54 T5: per-scope stat cards, line chart and drilldown. Every number
// comes from /analytics; an insufficient series renders a message, never a
// synthetic line.
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type {
  AnalyticsResponse,
  SeriesPoint,
  TuningScope,
} from "@/lib/services/decision-engine-tuning/types";
import DrilldownTable, { type DrilldownFilter } from "./DrilldownTable";
import { formatFraction, istDayRange, useApiData } from "./api";

type SeriesMetric = "targetHit" | "stopHit" | "active" | "hitRate";

const METRICS: Array<{ key: SeriesMetric; label: string }> = [
  { key: "targetHit", label: "Target hits" },
  { key: "stopHit", label: "Stop hits" },
  { key: "active", label: "Active" },
  { key: "hitRate", label: "Hit rate" },
];

/** Card key -> drilldown status filter (undefined = all rows). */
const CARD_STATUS: Record<string, string | undefined> = {
  totalRuns: undefined,
  totalJobs: undefined,
  activeTrackers: "active",
  activeSignals: "active",
  targetAchieved: "target_achieved",
  stopLossHit: "stop_loss_hit",
  expired: "expired",
};

interface Props {
  scope: TuningScope;
  onState?: (patch: Record<string, unknown>) => void;
}

export default function AnalyticsSection({ scope, onState }: Props) {
  const [days, setDays] = useState<"30" | "90">("30");
  const [metric, setMetric] = useState<SeriesMetric>("targetHit");
  const [filter, setFilter] = useState<DrilldownFilter | null>(null);

  const { data, loading, error, reload } = useApiData<AnalyticsResponse>(
    `/api/admin/decision-engine-tuning/analytics?scope=${scope}&days=${days}`,
  );

  useEffect(() => {
    setFilter(null);
  }, [scope]);

  const cards = useMemo(() => data?.cards ?? [], [data]);
  const target = cards.find((card) => card.key === "targetAchieved")?.value;
  const stop = cards.find((card) => card.key === "stopLossHit")?.value;
  const hitRate =
    target !== undefined && stop !== undefined && target + stop > 0 ? target / (target + stop) : null;

  const chartRows = useMemo(() => {
    if (!data || data.status !== "ok") return [];
    return data.series.flatMap((point) => {
      const raw = point[metric];
      if (raw == null || !Number.isFinite(raw)) return [];
      return [{ date: point.date, value: metric === "hitRate" ? raw * 100 : raw }];
    });
  }, [data, metric]);

  const openPoint = (point: SeriesPoint) => {
    setFilter({ ...istDayRange(point.date), label: `IST day ${point.date}` });
  };

  useEffect(() => {
    onState?.({
      analytics: {
        scope,
        days,
        metric,
        status: data?.status ?? null,
        cards: cards.map((card) => ({ key: card.key, value: card.value })),
        drilldown: filter?.label ?? null,
      },
    });
  }, [onState, scope, days, metric, data, cards, filter]);

  return (
    <section
      aria-label="Prediction analytics"
      className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
          {scope === "daily" ? "Daily" : "Swing"} prediction analytics
        </h2>
        {data && (
          <span className="text-xs text-gray-500 dark:text-gray-400">
            {data.status === "ok" ? "Data available" : "Insufficient data"}
          </span>
        )}
      </div>

      {loading && (
        <div aria-busy="true" data-testid="analytics-loading" className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-16 rounded-lg bg-gray-100 dark:bg-slate-700 animate-pulse" />
          ))}
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3">
          <p className="text-sm text-red-700 dark:text-red-300">Could not load analytics: {error}</p>
          <button
            type="button"
            onClick={reload}
            className="mt-2 px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && data && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {cards.map((card) => (
            <button
              key={card.key}
              type="button"
              data-testid={`card-${card.key}`}
              onClick={() => {
                const status = CARD_STATUS[card.key];
                setFilter({ status, label: status ? `Status: ${card.label}` : card.label });
              }}
              className="text-left rounded-lg border border-gray-200 dark:border-slate-600 p-3 hover:border-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <span className="block text-xs text-gray-500 dark:text-gray-400">{card.label}</span>
              <span className="block mt-1 text-xl font-semibold text-gray-900 dark:text-white tabular-nums">
                {card.value.toLocaleString("en-IN")}
              </span>
            </button>
          ))}
          <button
            type="button"
            data-testid="card-hitRate"
            onClick={() => setFilter({ label: "All rows" })}
            className="text-left rounded-lg border border-gray-200 dark:border-slate-600 p-3 hover:border-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <span className="block text-xs text-gray-500 dark:text-gray-400">Hit Rate</span>
            <span className="block mt-1 text-xl font-semibold text-gray-900 dark:text-white tabular-nums">
              {formatFraction(hitRate)}
            </span>
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="analytics-metric" className="text-sm text-gray-700 dark:text-gray-300">
          Chart metric
        </label>
        <select
          id="analytics-metric"
          value={metric}
          onChange={(e) => setMetric(e.target.value as SeriesMetric)}
          className="px-2 py-1 text-sm border border-gray-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-gray-900 dark:text-white"
        >
          {METRICS.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>

        <label htmlFor="analytics-range" className="text-sm text-gray-700 dark:text-gray-300">
          Chart range
        </label>
        <select
          id="analytics-range"
          value={days}
          onChange={(e) => setDays(e.target.value === "90" ? "90" : "30")}
          className="px-2 py-1 text-sm border border-gray-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-gray-900 dark:text-white"
        >
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </select>
      </div>

      {!loading && !error && chartRows.length === 0 && (
        <div
          data-testid="analytics-insufficient"
          className="rounded-lg border border-dashed border-gray-300 dark:border-slate-600 p-6 text-center"
        >
          <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">INSUFFICIENT DATA</p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {data?.reason ?? "No data for this metric in the selected window."} No chart is drawn and no
            number is claimed.
          </p>
        </div>
      )}

      {!loading && !error && chartRows.length > 0 && (
        <div data-testid="performance-chart" className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chartRows}
              margin={{ top: 8, right: 8, bottom: 8, left: 8 }}
              onClick={(state: unknown) => {
                const payload = (state as { activePayload?: Array<{ payload?: { date?: string } }> })
                  .activePayload?.[0]?.payload;
                if (payload?.date) openPoint({ date: payload.date });
              }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.3} />
              <XAxis dataKey="date" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip
                formatter={(value) =>
                  metric === "hitRate" ? `${Number(value).toFixed(1)}%` : String(value)
                }
              />
              <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={{ r: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {!loading && !error && data && data.series.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <caption className="sr-only">
              Series values for the selected scope and window; each date opens the drilldown
            </caption>
            <thead>
              <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                {["Date (IST)", "Runs", "Active", "Target", "Stop", "Expired", "Hit rate", "Drilldown"].map(
                  (label) => (
                    <th key={label} scope="col" className="py-1 pr-3 font-medium whitespace-nowrap">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="text-gray-900 dark:text-white">
              {data.series.map((point) => (
                <tr key={point.date} className="border-t border-gray-100 dark:border-slate-700/60">
                  <td className="py-1 pr-3 whitespace-nowrap">{point.date}</td>
                  <td className="py-1 pr-3 tabular-nums">{point.runs ?? "—"}</td>
                  <td className="py-1 pr-3 tabular-nums">{point.active ?? "—"}</td>
                  <td className="py-1 pr-3 tabular-nums">{point.targetHit ?? "—"}</td>
                  <td className="py-1 pr-3 tabular-nums">{point.stopHit ?? "—"}</td>
                  <td className="py-1 pr-3 tabular-nums">{point.expired ?? "—"}</td>
                  <td className="py-1 pr-3 tabular-nums">
                    {point.hitRate == null ? "—" : formatFraction(point.hitRate)}
                  </td>
                  <td className="py-1 pr-3 whitespace-nowrap">
                    <button
                      type="button"
                      data-testid={`point-${point.date}`}
                      onClick={() => openPoint(point)}
                      aria-label={`Open drilldown for ${point.date}`}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      View rows
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && !error && data && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {data.seriesKind === "swing-cohort"
            ? "Swing series: current status of signals posted that IST day (cohort), not daily transitions."
            : "Daily series: runs and status transitions per IST day."}{" "}
          Attribution:{" "}
          {data.attribution === "aggregate" ? "aggregate (no active window)" : "approximate active window"}.
          {data.window ? ` Active set ${data.window.paramSetId} since ${data.window.from}.` : ""}
        </p>
      )}

      {filter && <DrilldownTable scope={scope} filter={filter} onClear={() => setFilter(null)} />}
    </section>
  );
}
