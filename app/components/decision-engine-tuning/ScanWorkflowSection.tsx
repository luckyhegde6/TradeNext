"use client";

// Spec 56: workflow-driven Decision Engine scan.
// Pick one engine from the dropdown -> it loads that engine's latest run and
// results -> select stocks -> generate prediction targets for the selection ->
// publish them (confirmed + reasoned) to Today's Picks and Telegram.
// Every panel owns its loading/empty/error state and nothing is invented: a
// reduced prediction says so, an unavailable one carries no target.
import { useState } from "react";
import { formatDate, formatMoney, formatSignedPct, useApiData } from "./api";

interface RunCounts {
  screeners: number;
  rows: number;
}

interface RunSummary {
  id: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  counts: RunCounts;
  error: string | null;
}

interface MarketGuard {
  windowLabel: string;
  allowedNow: boolean;
  reason: string | null;
}

interface Engine {
  id: string;
  name: string;
  url: string;
  hasClause: boolean;
  marketGuard: MarketGuard;
  recentRuns: RunSummary[];
}

interface WorkflowData {
  engines: Engine[];
  generatedAt: string;
}

type PredictionStatus = "ready" | "reduced" | "unavailable";

interface Prediction {
  status: PredictionStatus;
  recommendation: "BUY" | "SELL" | null;
  targetPrice: number | null;
  stopLoss: number | null;
  confidence: number | null;
  analysisMode: string;
  price?: number | null;
  reason?: string;
  predictedAt?: string;
}

interface RunDetailRow {
  id: string;
  screenerId: string;
  symbol: string;
  name: string | null;
  close: number | null;
  changePercent: number | null;
  volume: number | null;
  capturedAt: string | null;
  prediction: Prediction | null;
  publishedAt: string | null;
}

interface RunDetailData {
  run: RunSummary;
  results: RunDetailRow[];
  total: number;
  limit: number;
}

type RunOutcomeStatus = "completed" | "failed" | "rejected";
type RunSource = "chartink_db" | "chartink_live" | "tradingview";

interface RunOutcome {
  engineId: string;
  name: string;
  status: RunOutcomeStatus;
  runId: string | null;
  count: number;
  source: RunSource | null;
  symbols: Array<{ symbol: string; close: number; changePercent: number }>;
  error: string | null;
  warning: string | null;
}

interface PublishOutcome {
  symbol: string;
  status: "published" | "skipped" | "failed";
  message: string;
  recommendationId?: string;
}

interface PublishSummary {
  runId: string | null;
  telegramSent: number;
  outcomes: PublishOutcome[];
}

const BASE = "/api/admin/decision-engine-tuning/scan-workflow";

const SOURCE_LABEL: Record<RunSource, string> = {
  chartink_db: "Chartink DB",
  chartink_live: "Chartink live",
  tradingview: "TradingView fallback",
};

function statusPill(status: string) {
  const tone =
    status === "completed"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300"
      : status === "failed"
        ? "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300"
        : status === "running"
          ? "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300"
          : "bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-gray-300";
  return (
    <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${tone}`}>
      {status}
    </span>
  );
}

function predictionPill(status: PredictionStatus) {
  const tone =
    status === "ready"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300"
      : status === "reduced"
        ? "bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300"
        : "bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-gray-300";
  return (
    <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${tone}`}>
      {status}
    </span>
  );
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

/** POST an action to the scan-workflow route and unwrap `{ success, data }`. */
async function postAction<T>(body: unknown): Promise<T> {
  const res = await fetch(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json: { success?: boolean; error?: string; data?: T } | null = await res
    .json()
    .catch(() => null);
  if (!res.ok || !json?.success || json.data === undefined) {
    throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
  }
  return json.data;
}

export default function ScanWorkflowSection() {
  const workflow = useApiData<WorkflowData>(BASE);
  const engines = workflow.data?.engines ?? [];

  const [engineId, setEngineId] = useState("");
  const activeEngineId = engines.some((e) => e.id === engineId)
    ? engineId
    : (engines[0]?.id ?? "");
  const activeEngine = engines.find((e) => e.id === activeEngineId) ?? null;

  const detail = useApiData<RunDetailData | null>(
    activeEngineId ? `${BASE}?engine=${encodeURIComponent(activeEngineId)}` : null,
  );
  const runId = detail.data?.run.id ?? null;
  const rows = detail.data?.results ?? [];

  // Selection and generated predictions are keyed by run id, so a run change
  // drops them without an effect.
  const [selection, setSelection] = useState<{ runId: string; symbols: string[] }>({
    runId: "",
    symbols: [],
  });
  const selected = selection.runId === runId ? selection.symbols : [];
  const setSelected = (symbols: string[]) => setSelection({ runId: runId ?? "", symbols });

  const [predictionState, setPredictionState] = useState<{
    runId: string;
    bySymbol: Record<string, Prediction>;
  }>({ runId: "", bySymbol: {} });
  const predictions = predictionState.runId === runId ? predictionState.bySymbol : {};
  const predictionFor = (row: RunDetailRow): Prediction | null =>
    predictions[row.symbol] ?? row.prediction;

  const [busy, setBusy] = useState<"run" | "predict" | "publish" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [runOutcome, setRunOutcome] = useState<RunOutcome | null>(null);
  const [publishSummary, setPublishSummary] = useState<PublishSummary | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");

  const runNow = async () => {
    if (!activeEngine) return;
    setBusy("run");
    setActionError(null);
    setRunOutcome(null);
    try {
      const data = await postAction<{ outcomes: RunOutcome[] }>({
        action: "run",
        engineIds: [activeEngine.id],
      });
      setRunOutcome(data.outcomes[0] ?? null);
      workflow.reload();
      detail.reload();
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const generateTargets = async () => {
    if (!runId || selected.length === 0) return;
    setBusy("predict");
    setActionError(null);
    setPublishSummary(null);
    try {
      const data = await postAction<{ outcomes: Array<Prediction & { symbol: string }> }>({
        action: "predict",
        runId,
        symbols: selected,
      });
      setPredictionState({
        runId,
        bySymbol: Object.fromEntries(data.outcomes.map((o) => [o.symbol, o])),
      });
      detail.reload();
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const publishableSelected = selected.filter((symbol) => {
    const row = rows.find((r) => r.symbol === symbol);
    if (!row || row.publishedAt) return false;
    const prediction = predictionFor(row);
    return (
      prediction != null && prediction.status !== "unavailable" && prediction.targetPrice != null
    );
  });

  const publish = async () => {
    if (!runId || reason.trim() === "" || publishableSelected.length === 0) return;
    setBusy("publish");
    setActionError(null);
    try {
      const data = await postAction<PublishSummary>({
        action: "publish",
        runId,
        symbols: publishableSelected,
        reason: reason.trim(),
        confirm: true,
      });
      setPublishSummary(data);
      setConfirming(false);
      setReason("");
      detail.reload();
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const selectable = rows.filter((row) => row.close != null);
  const allSelected =
    selectable.length > 0 && selectable.every((row) => selected.includes(row.symbol));

  const toggle = (symbol: string) =>
    setSelected(
      selected.includes(symbol) ? selected.filter((s) => s !== symbol) : [...selected, symbol],
    );

  return (
    <div className="space-y-6">
      <section
        aria-label="Decision engine scan workflow"
        className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Scan Workflow</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Pick an engine, generate prediction targets for its picks, then publish them. Runs are
              persisted and guarded by the IST market window.
            </p>
          </div>
          {workflow.data && (
            <span className="text-xs text-gray-500 dark:text-gray-400">
              As of {formatDate(workflow.data.generatedAt)}
            </span>
          )}
        </div>

        {workflow.loading && <PanelSkeleton />}

        {!workflow.loading && workflow.error && (
          <PanelError message={`Could not load scan workflow: ${workflow.error}`} onRetry={workflow.reload} />
        )}

        {!workflow.loading && !workflow.error && engines.length === 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">No decision engines configured.</p>
        )}

        {!workflow.loading && !workflow.error && engines.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="scan-engine" className="text-xs font-medium text-gray-700 dark:text-gray-200">
                Engine
              </label>
              <select
                id="scan-engine"
                value={activeEngineId}
                onChange={(e) => setEngineId(e.target.value)}
                className="px-2 py-1.5 text-sm rounded border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                {engines.map((engine) => (
                  <option key={engine.id} value={engine.id}>
                    {engine.name}
                  </option>
                ))}
              </select>

              {activeEngine && (
                <span
                  title={activeEngine.marketGuard.reason ?? undefined}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${
                    activeEngine.marketGuard.allowedNow
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300"
                      : "bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300"
                  }`}
                >
                  {activeEngine.marketGuard.allowedNow ? "Window open" : "Window closed"}
                </span>
              )}

              <button
                type="button"
                onClick={runNow}
                disabled={
                  !activeEngine ||
                  !activeEngine.marketGuard.allowedNow ||
                  !activeEngine.hasClause ||
                  busy !== null
                }
                title={activeEngine?.marketGuard.reason ?? undefined}
                className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busy === "run" ? "Running…" : "Run now"}
              </button>
            </div>

            {activeEngine && (
              <p className="text-xs text-gray-600 dark:text-gray-300">
                Window: {activeEngine.marketGuard.windowLabel} · Last run:{" "}
                {activeEngine.recentRuns[0]
                  ? `${activeEngine.recentRuns[0].status} · ${formatDate(activeEngine.recentRuns[0].startedAt)} · ${activeEngine.recentRuns[0].counts.rows} picks`
                  : "never"}
                {!activeEngine.hasClause && " · no scan clause configured"}
              </p>
            )}

            {runOutcome && (
              <div
                data-testid="run-outcome"
                className={`rounded border p-2 text-xs space-y-1 ${
                  runOutcome.status === "completed"
                    ? "border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200"
                    : "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300"
                }`}
              >
                {runOutcome.status === "completed" ? (
                  <p>
                    Completed · {runOutcome.count} picks
                    {runOutcome.source ? ` · ${SOURCE_LABEL[runOutcome.source]}` : ""}
                  </p>
                ) : (
                  <p role="alert">{runOutcome.error ?? "Scan did not complete."}</p>
                )}
                {runOutcome.warning && (
                  <p className="text-amber-700 dark:text-amber-300">{runOutcome.warning}</p>
                )}
              </div>
            )}
          </div>
        )}

        {actionError && (
          <p role="alert" className="text-xs text-red-700 dark:text-red-300">
            {actionError}
          </p>
        )}
      </section>

      {activeEngineId && (
        <section
          aria-label="Scan results"
          className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Scan results</h2>
            {detail.data && (
              <span className="text-xs text-gray-500 dark:text-gray-400">
                Run {detail.data.run.id.slice(0, 8)} · {detail.data.run.counts.rows} picks
              </span>
            )}
          </div>

          {detail.loading && <PanelSkeleton />}

          {!detail.loading && detail.error && (
            <PanelError message={`Could not load run details: ${detail.error}`} onRetry={detail.reload} />
          )}

          {!detail.loading && !detail.error && detail.data === null && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              No runs recorded for this engine yet. Run it to create one.
            </p>
          )}

          {!detail.loading && !detail.error && detail.data && (
            <>
              <dl className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                <div>
                  <dt className="text-gray-500 dark:text-gray-400">Run id</dt>
                  <dd className="font-mono break-all text-gray-900 dark:text-white">
                    {detail.data.run.id}
                  </dd>
                </div>
                <div>
                  <dt className="text-gray-500 dark:text-gray-400">Status</dt>
                  <dd>{statusPill(detail.data.run.status)}</dd>
                </div>
                <div>
                  <dt className="text-gray-500 dark:text-gray-400">Started</dt>
                  <dd className="text-gray-900 dark:text-white">{formatDate(detail.data.run.startedAt)}</dd>
                </div>
                <div>
                  <dt className="text-gray-500 dark:text-gray-400">Picks</dt>
                  <dd className="text-gray-900 dark:text-white tabular-nums">
                    {detail.data.run.counts.rows}
                  </dd>
                </div>
              </dl>

              {detail.data.run.error && (
                <p
                  className={`text-xs break-words ${
                    detail.data.run.status === "completed"
                      ? "text-amber-700 dark:text-amber-300"
                      : "text-red-700 dark:text-red-300"
                  }`}
                >
                  {detail.data.run.error}
                </p>
              )}

              {rows.length === 0 ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  No symbols recorded for this run.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={generateTargets}
                      disabled={selected.length === 0 || busy !== null}
                      className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {busy === "predict" ? "Generating…" : `Generate targets (${selected.length})`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirming(true)}
                      disabled={publishableSelected.length === 0 || busy !== null || confirming}
                      className="px-3 py-1.5 text-xs rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Publish ({publishableSelected.length})
                    </button>
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {selected.length} selected · prediction targets only, no AI call
                    </span>
                  </div>

                  {confirming && (
                    <div
                      role="dialog"
                      aria-label="Confirm publish"
                      className="rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2"
                    >
                      <p className="text-xs text-amber-800 dark:text-amber-200">
                        Publish {publishableSelected.length} pick(s) to Today&apos;s Picks and send ONE
                        Telegram broadcast?
                      </p>
                      <label htmlFor="publish-reason" className="block text-xs font-medium text-gray-700 dark:text-gray-200">
                        Reason (required)
                      </label>
                      <input
                        id="publish-reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        maxLength={500}
                        className="w-full px-2 py-1.5 text-sm rounded border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-gray-900 dark:text-white"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={publish}
                          disabled={reason.trim() === "" || busy === "publish"}
                          className="px-3 py-1.5 text-xs rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {busy === "publish" ? "Publishing…" : "Confirm publish"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirming(false)}
                          disabled={busy === "publish"}
                          className="px-3 py-1.5 text-xs rounded border border-gray-300 dark:border-slate-600 text-gray-700 dark:text-gray-200"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {publishSummary && (
                    <div
                      data-testid="publish-summary"
                      className="rounded border border-gray-200 dark:border-slate-600 p-2 text-xs space-y-1 text-gray-700 dark:text-gray-200"
                    >
                      <p className="font-medium">
                        {publishSummary.runId
                          ? `Published · run ${publishSummary.runId.slice(0, 8)} · Telegram sent ${publishSummary.telegramSent}`
                          : "Nothing published"}
                      </p>
                      <ul className="space-y-0.5">
                        {publishSummary.outcomes.map((outcome) => (
                          <li key={outcome.symbol}>
                            {outcome.symbol}: {outcome.status} · {outcome.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {Object.keys(predictions).length > 0 && (
                    <div
                      aria-label="Prediction preview"
                      className="rounded border border-gray-200 dark:border-slate-600 p-2 space-y-1"
                    >
                      <p className="text-xs font-medium text-gray-700 dark:text-gray-200">
                        Prediction preview
                      </p>
                      <ul className="space-y-0.5 text-xs text-gray-700 dark:text-gray-300">
                        {selected
                          .filter((symbol) => predictions[symbol])
                          .map((symbol) => {
                            const p = predictions[symbol];
                            return (
                              <li key={symbol} className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-gray-900 dark:text-white">{symbol}</span>
                                {predictionPill(p.status)}
                                <span>{p.recommendation ?? "—"}</span>
                                <span className="tabular-nums">target {formatMoney(p.targetPrice)}</span>
                                <span className="tabular-nums">stop {formatMoney(p.stopLoss)}</span>
                                <span className="tabular-nums">
                                  confidence {p.confidence == null ? "—" : `${Number(p.confidence.toFixed(1))}%`}
                                </span>
                                {p.reason && (
                                  <span className="text-amber-700 dark:text-amber-300">{p.reason}</span>
                                )}
                              </li>
                            );
                          })}
                      </ul>
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="min-w-full text-sm">
                      <caption className="sr-only">
                        Symbols captured by this scan run with price, prediction and chart link
                      </caption>
                      <thead>
                        <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                          <th scope="col" className="py-1 pr-3 font-medium">
                            <input
                              type="checkbox"
                              aria-label="Select all symbols"
                              checked={allSelected}
                              disabled={selectable.length === 0}
                              onChange={(e) =>
                                setSelected(e.target.checked ? selectable.map((r) => r.symbol) : [])
                              }
                            />
                          </th>
                          {["Symbol", "Price", "% change", "Volume", "Prediction", "Chart"].map(
                            (label) => (
                              <th
                                key={label}
                                scope="col"
                                className="py-1 pr-3 font-medium whitespace-nowrap"
                              >
                                {label}
                              </th>
                            ),
                          )}
                        </tr>
                      </thead>
                      <tbody className="text-gray-900 dark:text-white">
                        {rows.map((row) => {
                          const prediction = predictionFor(row);
                          return (
                            <tr
                              key={row.id}
                              className="border-t border-gray-100 dark:border-slate-700/60"
                            >
                              <td className="py-1 pr-3">
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${row.symbol}`}
                                  checked={selected.includes(row.symbol)}
                                  disabled={row.close == null}
                                  title={row.close == null ? "No usable price" : undefined}
                                  onChange={() => toggle(row.symbol)}
                                />
                              </td>
                              <td className="py-1 pr-3 whitespace-nowrap font-medium">
                                {row.symbol}
                              </td>
                              <td className="py-1 pr-3 whitespace-nowrap tabular-nums">
                                {formatMoney(row.close)}
                              </td>
                              <td className="py-1 pr-3 whitespace-nowrap tabular-nums">
                                {formatSignedPct(row.changePercent)}
                              </td>
                              <td className="py-1 pr-3 whitespace-nowrap tabular-nums">
                                {row.volume == null ? "—" : row.volume.toLocaleString("en-IN")}
                              </td>
                              <td className="py-1 pr-3">
                                {prediction ? (
                                  <span
                                    className="inline-flex flex-wrap items-center gap-1 text-xs"
                                    title={prediction.reason ?? undefined}
                                  >
                                    {predictionPill(prediction.status)}
                                    <span className="font-medium">
                                      {prediction.recommendation ?? "—"}
                                    </span>
                                    <span className="tabular-nums">
                                      T {formatMoney(prediction.targetPrice)}
                                    </span>
                                    <span className="tabular-nums">
                                      SL {formatMoney(prediction.stopLoss)}
                                    </span>
                                    <span className="tabular-nums">
                                      {prediction.confidence == null
                                        ? "—"
                                        : `${Number(prediction.confidence.toFixed(1))}%`}
                                    </span>
                                    {row.publishedAt && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300">
                                        published
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span className="text-xs text-gray-400 dark:text-gray-500">
                                    not predicted
                                  </span>
                                )}
                              </td>
                              <td className="py-1 pr-3 whitespace-nowrap">
                                <a
                                  href={`/company/${encodeURIComponent(row.symbol)}`}
                                  className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                                >
                                  Chart
                                </a>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
