"use client";

// Spec 55 T8: admin market-scan console.
// Category cards → drilldown table → tick rows → add to recommendations or
// post (confirmed, with a reason) to Today's Picks + Market Watch + Telegram.
// All data comes from /api/admin/market-scan; no Prisma in the client.

import { useCallback, useEffect, useMemo, useState } from "react";

type ScanCategory =
  | "most_active"
  | "gainers"
  | "losers"
  | "volume_gainers"
  | "price_band"
  | "week52_high";

interface ScanItem {
  id: string;
  symbol: string;
  companyName: string | null;
  category: string;
  ltp: number | null;
  pChange: number | null;
  predictionStatus: string;
  recommendation: string | null;
  targetPrice: number | null;
  stopLoss: number | null;
  confidence: number | null;
  analysisMode: string | null;
  added: boolean;
  posted: boolean;
}

interface ScanSlot {
  id: string;
  tradingDate: string;
  slot: string;
  status: string;
  totalCount: number;
  readyCount: number;
  reducedCount: number;
  unavailableCount: number;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
  items: ScanItem[];
}

interface Outcome {
  symbol: string;
  status: string;
  message: string;
}

const CATEGORIES: { key: ScanCategory; label: string }[] = [
  { key: "most_active", label: "Most active" },
  { key: "gainers", label: "Gainers" },
  { key: "losers", label: "Losers" },
  { key: "volume_gainers", label: "Volume gainers" },
  { key: "price_band", label: "Upper-band hitters" },
  { key: "week52_high", label: "52-week high" },
];

/** NSE technical charting deep link (indicator/timeframe cannot be preset). */
function nseChartUrl(symbol: string): string {
  return `https://charting.nseindia.in/?symbol=${encodeURIComponent(`${symbol}-EQ`)}`;
}

function money(value: number | null): string {
  return value == null
    ? "—"
    : value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function signed(value: number | null, suffix = ""): string {
  if (value == null) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}${suffix}`;
}

const changeTone = (value: number | null): string =>
  value == null
    ? "text-gray-500 dark:text-slate-400"
    : value > 0
      ? "text-emerald-600 dark:text-emerald-400"
      : value < 0
        ? "text-red-600 dark:text-red-400"
        : "text-gray-500 dark:text-slate-400";

const PREDICTION_BADGE: Record<string, string> = {
  ready: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  reduced: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  unavailable: "bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300",
};

const REC_BADGE: Record<string, string> = {
  BUY: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  SELL: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  HOLD: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
};

function Badge({ children, className }: { children: React.ReactNode; className: string }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${className}`}>{children}</span>;
}

export default function AdminMarketScanPage() {
  const [slots, setSlots] = useState<ScanSlot[]>([]);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<ScanCategory | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);

  const [postOpen, setPostOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/market-scan", { cache: "no-store" });
      const json: { success?: boolean; slots?: ScanSlot[]; error?: string } | null = await res
        .json()
        .catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
      const next = Array.isArray(json.slots) ? json.slots : [];
      setSlots(next);
      setActiveSlotId((prev) =>
        next.some((s) => s.id === prev) ? prev : next[0]?.id ?? null,
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const activeSlot = useMemo(
    () => slots.find((s) => s.id === activeSlotId) ?? null,
    [slots, activeSlotId],
  );

  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of activeSlot?.items ?? []) map[item.category] = (map[item.category] ?? 0) + 1;
    return map;
  }, [activeSlot]);

  const categoryItems = useMemo(() => {
    if (!activeSlot || !activeCategory) return [];
    return activeSlot.items.filter((i) => i.category === activeCategory);
  }, [activeSlot, activeCategory]);

  const selectedItems = categoryItems.filter((i) => selected.has(i.id));
  const symbols = [...new Set(selectedItems.map((i) => i.symbol))];
  const allSelected = categoryItems.length > 0 && categoryItems.every((i) => selected.has(i.id));

  const openCategory = (category: ScanCategory) => {
    setActiveCategory(category);
    setSelected(new Set());
    setOutcomes([]);
  };

  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(categoryItems.map((i) => i.id)));
  };

  const postAction = useCallback(async (body: Record<string, unknown>) => {
    setBusy(true);
    setNotice(null);
    setActionError(null);
    try {
      const res = await fetch("/api/admin/market-scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json: Record<string, unknown> | null = await res.json().catch(() => null);
      if (!res.ok || json?.success === false) {
        throw new Error(typeof json?.error === "string" ? json.error : `Request failed (HTTP ${res.status})`);
      }
      return json;
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const handleRunNow = async () => {
    const json = await postAction({ action: "run_now" });
    if (json) setNotice(`Scan queued (task ${String(json.taskId ?? "?")}). Refresh in a minute for the new slot.`);
  };

  const handleAdd = async () => {
    if (!activeSlot || symbols.length === 0) return;
    const json = await postAction({
      action: "add_to_recommendations",
      slotId: activeSlot.id,
      symbols,
    });
    if (!json) return;
    setOutcomes((json.outcomes as Outcome[]) ?? []);
    setNotice(`Added ${symbols.length} symbol(s) to recommendations.`);
    setSelected(new Set());
    setReloadKey((k) => k + 1);
  };

  const handlePost = async () => {
    if (!activeSlot || symbols.length === 0 || !reason.trim() || !confirmed) return;
    const json = await postAction({
      action: "post",
      slotId: activeSlot.id,
      symbols,
      reason: reason.trim(),
      confirm: true,
    });
    if (!json) return;
    setOutcomes((json.outcomes as Outcome[]) ?? []);
    setNotice(
      `Posted ${symbols.length} symbol(s); Telegram sent to ${String(json.telegramSent ?? 0)} subscriber(s).`,
    );
    setPostOpen(false);
    setReason("");
    setConfirmed(false);
    setSelected(new Set());
    setReloadKey((k) => k + 1);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Market Scan</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400">
            Three NSE snapshots a day (09:30 / 12:30 / 15:30 IST). Targets are technical
            prediction targets, not AI verdicts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            disabled={loading}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-slate-600 dark:text-gray-200 dark:hover:bg-slate-700"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={handleRunNow}
            disabled={busy}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
          >
            {busy ? "Working…" : "Run now"}
          </button>
        </div>
      </header>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {actionError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          {actionError}
        </div>
      )}

      {outcomes.length > 0 && (
        <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
          <h2 className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">Outcomes</h2>
          <ul className="space-y-1 text-sm">
            {outcomes.map((o) => (
              <li key={o.symbol} className="flex items-center gap-2 text-gray-700 dark:text-slate-300">
                <span className="font-medium">{o.symbol}</span>
                <Badge
                  className={
                    o.status === "added" || o.status === "posted"
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                      : "bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300"
                  }
                >
                  {o.status}
                </Badge>
                <span className="text-gray-500 dark:text-slate-400">{o.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loading && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg bg-gray-100 motion-reduce:animate-none dark:bg-slate-800" />
          ))}
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950/30">
          <p className="text-sm text-red-700 dark:text-red-300">Could not load scan slots: {error}</p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && slots.length === 0 && (
        <div className="rounded-lg border border-dashed border-gray-300 p-10 text-center dark:border-slate-600">
          <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">No scan slots yet</p>
          <p className="mt-1 text-xs text-gray-500 dark:text-slate-400">
            Run a scan now, or wait for the scheduled 09:30 / 12:30 / 15:30 IST slots.
          </p>
        </div>
      )}

      {!loading && !error && slots.length > 0 && (
        <>
          <section className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
            <label htmlFor="scan-slot" className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Slot
            </label>
            <select
              id="scan-slot"
              value={activeSlotId ?? ""}
              onChange={(e) => {
                setActiveSlotId(e.target.value);
                setActiveCategory(null);
                setSelected(new Set());
                setOutcomes([]);
              }}
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 dark:border-slate-600 dark:bg-slate-700 dark:text-white"
            >
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.tradingDate} · {s.slot}
                </option>
              ))}
            </select>

            {activeSlot && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-slate-400">
                <Badge
                  className={
                    activeSlot.status === "ok"
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                      : activeSlot.status === "partial"
                        ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                        : "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
                  }
                >
                  {activeSlot.status}
                </Badge>
                <span>{activeSlot.totalCount} rows</span>
                <span>ready {activeSlot.readyCount}</span>
                <span>reduced {activeSlot.reducedCount}</span>
                <span>unavailable {activeSlot.unavailableCount}</span>
                {activeSlot.durationMs != null && <span>{(activeSlot.durationMs / 1000).toFixed(1)}s</span>}
                {activeSlot.error && <span className="text-red-600 dark:text-red-400">error: {activeSlot.error}</span>}
              </div>
            )}
          </section>

          <section aria-label="Scan categories" className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {CATEGORIES.map((c) => (
              <button
                key={c.key}
                type="button"
                aria-pressed={activeCategory === c.key}
                onClick={() => openCategory(c.key)}
                className={`rounded-lg border p-4 text-left transition-colors ${
                  activeCategory === c.key
                    ? "border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950/30"
                    : "border-gray-200 bg-white hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700/60"
                }`}
              >
                <span className="block text-xs text-gray-500 dark:text-slate-400">{c.label}</span>
                <span className="mt-1 block text-2xl font-semibold text-gray-900 tabular-nums dark:text-white">
                  {counts[c.key] ?? 0}
                </span>
              </button>
            ))}
          </section>

          {activeCategory && (
            <section className="rounded-lg border border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 dark:border-slate-700">
                <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                  {CATEGORIES.find((c) => c.key === activeCategory)?.label} · {categoryItems.length} rows ·{" "}
                  {symbols.length} selected
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAdd}
                    disabled={busy || symbols.length === 0}
                    className="rounded-lg border border-blue-500/40 bg-blue-600/10 px-3 py-1.5 text-sm font-medium text-blue-700 transition-colors hover:bg-blue-600/20 disabled:opacity-50 dark:text-blue-300"
                  >
                    Add to recommendations
                  </button>
                  <button
                    type="button"
                    onClick={() => setPostOpen(true)}
                    disabled={busy || symbols.length === 0}
                    className="rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-violet-700 disabled:opacity-50"
                  >
                    Post
                  </button>
                </div>
              </div>

              {categoryItems.length === 0 ? (
                <p className="p-6 text-sm text-gray-500 dark:text-slate-400">
                  No rows in this category for this slot.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <caption className="sr-only">Scan rows for the selected category</caption>
                    <thead>
                      <tr className="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-slate-700 dark:text-slate-400">
                        <th scope="col" className="px-3 py-2">
                          <input
                            type="checkbox"
                            aria-label="Select all rows"
                            checked={allSelected}
                            onChange={toggleAll}
                            className="rounded border-gray-300"
                          />
                        </th>
                        <th scope="col" className="px-3 py-2">Symbol</th>
                        <th scope="col" className="px-3 py-2">Company</th>
                        <th scope="col" className="px-3 py-2 text-right">LTP</th>
                        <th scope="col" className="px-3 py-2 text-right">% Chg</th>
                        <th scope="col" className="px-3 py-2">Prediction</th>
                        <th scope="col" className="px-3 py-2">Rec</th>
                        <th scope="col" className="px-3 py-2 text-right">Target</th>
                        <th scope="col" className="px-3 py-2 text-right">Stop</th>
                        <th scope="col" className="px-3 py-2 text-right">Conf.</th>
                        <th scope="col" className="px-3 py-2">State</th>
                        <th scope="col" className="px-3 py-2">Chart</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-slate-700/60">
                      {categoryItems.map((item) => (
                        <tr key={item.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/40">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              aria-label={`Select ${item.symbol}`}
                              checked={selected.has(item.id)}
                              onChange={() => toggleRow(item.id)}
                              className="rounded border-gray-300"
                            />
                          </td>
                          <td className="px-3 py-2 font-medium">
                            <a
                              href={`/company/${item.symbol}`}
                              className="text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {item.symbol}
                            </a>
                          </td>
                          <td className="max-w-[14rem] truncate px-3 py-2 text-gray-600 dark:text-slate-300">
                            {item.companyName ?? "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-900 dark:text-white">
                            {money(item.ltp)}
                          </td>
                          <td className={`px-3 py-2 text-right tabular-nums ${changeTone(item.pChange)}`}>
                            {signed(item.pChange, "%")}
                          </td>
                          <td className="px-3 py-2">
                            <Badge className={PREDICTION_BADGE[item.predictionStatus] ?? PREDICTION_BADGE.unavailable}>
                              {item.predictionStatus}
                            </Badge>
                          </td>
                          <td className="px-3 py-2">
                            {item.recommendation ? (
                              <Badge className={REC_BADGE[item.recommendation] ?? REC_BADGE.HOLD}>
                                {item.recommendation}
                              </Badge>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-blue-600 dark:text-blue-400">
                            {money(item.targetPrice)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                            {money(item.stopLoss)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-600 dark:text-slate-300">
                            {item.confidence == null ? "—" : `${Math.round(item.confidence)}%`}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex gap-1">
                              {item.added && (
                                <Badge className="bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
                                  added
                                </Badge>
                              )}
                              {item.posted && (
                                <Badge className="bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300">
                                  posted
                                </Badge>
                              )}
                              {!item.added && !item.posted && (
                                <span className="text-xs text-gray-400 dark:text-slate-500">pending</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <a
                              href={nseChartUrl(item.symbol)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs text-gray-500 underline hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-200"
                            >
                              NSE ↗
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {postOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/60"
            aria-hidden="true"
            onClick={() => !busy && setPostOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="post-dialog-title"
            className="relative w-full max-w-lg space-y-4 rounded-xl border border-gray-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-800"
          >
            <h2 id="post-dialog-title" className="text-lg font-bold text-gray-900 dark:text-white">
              Post {symbols.length} pick(s)
            </h2>
            <p className="text-sm text-gray-600 dark:text-slate-300">
              This publishes to <strong>Today&apos;s Picks</strong>, the <strong>Market Watch</strong> dashboard
              widget and sends <strong>one Telegram broadcast</strong>. Already-posted rows are skipped.
            </p>
            <div>
              <label htmlFor="post-reason" className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
                Reason (required)
              </label>
              <textarea
                id="post-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                maxLength={500}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-slate-600 dark:bg-slate-700 dark:text-white"
              />
            </div>
            <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5 rounded border-gray-300"
              />
              I confirm this posts publicly and sends the Telegram broadcast.
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPostOpen(false)}
                disabled={busy}
                className="rounded-lg bg-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-300 disabled:opacity-50 dark:bg-slate-700 dark:text-gray-200 dark:hover:bg-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handlePost}
                disabled={busy || !reason.trim() || !confirmed}
                className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"
              >
                {busy ? "Posting…" : "Post"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
