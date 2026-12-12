"use client";

// Spec 50 §8 admin UI. Phase B is read-only: the tuning controls stay disabled
// until the server reports the feature flag as enabled (Phase C, separately approved).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type {
  DecisionParam,
  EvaluationMetrics,
  TuningScope,
} from "@/lib/services/decision-engine-tuning/types";

interface ConfigData {
  version: number;
  paramSetId: string | null;
  params: DecisionParam[];
  scope: TuningScope;
  featureFlag: "disabled" | "enabled";
}

type MetricKey = "hitRate" | "averageReturnPct";

type ModelContext = {
  registerTool?: (tool: unknown, options?: { signal?: AbortSignal }) => unknown;
};

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  const json: { success?: boolean; data?: T; error?: string } | null = await res.json().catch(() => null);
  if (!res.ok || !json?.success || !json.data) {
    throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
  }
  return json.data;
}

function formatPct(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? "—" : `${(value * 100).toFixed(2)}%`;
}

function formatNum(value: number | undefined, suffix = ""): string {
  return value === undefined || !Number.isFinite(value) ? "—" : `${value.toFixed(2)}${suffix}`;
}

export default function DecisionEngineTuningClient() {
  const [scope, setScope] = useState<TuningScope>("daily");
  const [config, setConfig] = useState<ConfigData | null>(null);
  const [metrics, setMetrics] = useState<EvaluationMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [selectedKey, setSelectedKey] = useState("");
  const [valueText, setValueText] = useState("");
  const [metricKey, setMetricKey] = useState<MetricKey>("hitRate");

  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const base = "/api/admin/decision-engine-tuning";
    Promise.all([
      getJson<ConfigData>(`${base}/config?scope=${scope}`),
      getJson<EvaluationMetrics>(`${base}/metrics?scope=${scope}`),
    ])
      .then(([cfg, met]) => {
        if (cancelled) return;
        setConfig(cfg);
        setMetrics(met);
        setRollbackTarget(cfg.paramSetId ?? "");
        const first = cfg.params[0];
        setSelectedKey((prev) =>
          cfg.params.some((p) => p.key === prev) ? prev : first?.key ?? "",
        );
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, reloadKey]);

  const params = config?.params ?? [];
  const selected = useMemo(
    () => params.find((p) => p.key === selectedKey) ?? params[0],
    [params, selectedKey],
  );
  const readOnly = config?.featureFlag !== "enabled";

  // Reset the editor when the selected parameter changes (never clamp silently).
  useEffect(() => {
    setValueText(selected ? String(selected.current) : "");
  }, [selected]);

  const parsedValue = Number(valueText);
  const hasValue = valueText.trim() !== "" && Number.isFinite(parsedValue);
  const inRange =
    selected !== undefined && hasValue && parsedValue >= selected.min && parsedValue <= selected.max;
  const valueValid = selected !== undefined && inRange;
  const valueError =
    selected === undefined || valueText.trim() === ""
      ? null
      : !Number.isFinite(parsedValue)
        ? "Enter a number."
        : parsedValue < selected.min || parsedValue > selected.max
          ? `Enter a value between ${selected.min} and ${selected.max}${selected.unit ? ` ${selected.unit}` : ""}.`
          : null;
  const sliderValue = valueValid ? parsedValue : selected?.current ?? 0;

  const disabledEditor = readOnly || !selected || !selected.available;

  const stateRef = useRef<Record<string, unknown>>({});
  useEffect(() => {
    stateRef.current = {
      scope,
      version: config?.version ?? null,
      paramSetId: config?.paramSetId ?? null,
      featureFlag: config?.featureFlag ?? "disabled",
      metrics: metrics ? { status: metrics.status, sampleCount: metrics.sampleCount, reason: metrics.reason ?? null } : null,
      params: params.map((p) => ({
        key: p.key,
        current: p.current,
        min: p.min,
        max: p.max,
        available: p.available,
      })),
    };
  }, [scope, config, metrics, params]);

  // WebMCP: small read-only tool surface, feature-detected (no writes, no secrets).
  useEffect(() => {
    const mc = (document as unknown as { modelContext?: ModelContext }).modelContext;
    if (!mc?.registerTool) return;
    const ac = new AbortController();
    mc.registerTool(
      {
        name: "get_decision_tuning_state",
        description:
          "Read the current Decision Engine Tuning admin state: scope, parameter inventory, feature-flag state and metrics status. Read-only.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          return { content: [{ type: "text", text: JSON.stringify(stateRef.current) }] };
        },
      },
      { signal: ac.signal },
    );
    mc.registerTool(
      {
        name: "select_decision_tuning_scope",
        description:
          "Switch the visible Daily/Swing scope on the tuning page. Affects only what is displayed; nothing is written.",
        inputSchema: {
          type: "object",
          properties: { scope: { type: "string", enum: ["daily", "swing"], description: "Scope to display." } },
          required: ["scope"],
          additionalProperties: false,
        },
        async execute(args: unknown) {
          const next = (args as { scope?: unknown } | null)?.scope;
          if (next !== "daily" && next !== "swing") {
            return {
              content: [{ type: "text", text: "Invalid scope: expected daily or swing." }],
              isError: true,
            };
          }
          setScope(next);
          return { content: [{ type: "text", text: `Scope set to ${next}.` }] };
        },
      },
      { signal: ac.signal },
    );
    return () => ac.abort();
  }, []);

  const valuesPayload = useCallback(() => {
    if (!config) return {};
    const values: Record<string, number> = {};
    for (const p of config.params) {
      values[p.key] = p.key === selected?.key && valueValid ? parsedValue : p.current;
    }
    return values;
  }, [config, selected, valueValid, parsedValue]);

  const postAction = useCallback(
    async (path: string, body: unknown) => {
      setBusy(true);
      setNotice(null);
      setActionError(null);
      try {
        const res = await fetch(`/api/admin/decision-engine-tuning/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const json: { success?: boolean; error?: string; data?: { violations?: Array<{ field: string; message: string }> } } | null =
          await res.json().catch(() => null);
        const violations = json?.data?.violations ?? [];
        if (!res.ok || json?.success === false || violations.length > 0) {
          const detail = violations.length
            ? violations.map((v) => `${v.field}: ${v.message}`).join("; ")
            : json?.error || `Request failed (HTTP ${res.status})`;
          throw new Error(detail);
        }
        setNotice(`${path === "validate" ? "Validation" : path === "apply" ? "Apply" : "Rollback"} succeeded (HTTP ${res.status}).`);
        if (path !== "validate") setReloadKey((k) => k + 1);
      } catch (e: unknown) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const canSubmitAction =
    !readOnly && config !== null && reason.trim() !== "" && confirmed && valueValid && !busy;

  const chartData =
    metrics?.status === "ok"
      ? [
          metricKey === "hitRate"
            ? { name: "Hit rate", value: (metrics.hitRate ?? 0) * 100 }
            : { name: "Average return", value: metrics.averageReturnPct ?? 0 },
        ]
      : [];

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Decision Engine Tuning</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Daily + Swing prediction parameters. Read-only until the tuning feature flag is enabled.
          </p>
        </div>
        <span
          className={`text-xs px-2 py-1 rounded-full font-medium ${
            readOnly
              ? "bg-yellow-100 dark:bg-yellow-900 text-yellow-700 dark:text-yellow-300"
              : "bg-green-100 dark:bg-green-900 text-green-700 dark:text-green-300"
          }`}
        >
          {readOnly ? "Read-only (Phase B)" : "Tuning enabled (Phase C)"}
        </span>
      </header>

      {loading && (
        <div className="space-y-3" aria-busy="true" data-testid="tuning-loading">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 rounded-lg bg-gray-100 dark:bg-slate-800 animate-pulse" />
          ))}
        </div>
      )}

      {!loading && error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4" role="alert">
          <p className="text-sm text-red-700 dark:text-red-300">Could not load tuning data: {error}</p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="mt-2 px-3 py-1.5 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && config && (
        <>
          <section className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-gray-200 dark:border-slate-700">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="tuning-scope" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Scope
                </label>
                <select
                  id="tuning-scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value === "swing" ? "swing" : "daily")}
                  className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white"
                >
                  <option value="daily">Daily</option>
                  <option value="swing">Swing</option>
                </select>
              </div>
              <div>
                <label htmlFor="tuning-param" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Parameter
                </label>
                <select
                  id="tuning-param"
                  value={selected?.key ?? ""}
                  onChange={(e) => setSelectedKey(e.target.value)}
                  disabled={params.length === 0}
                  className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white disabled:opacity-60"
                >
                  {params.length === 0 && <option value="">No approved parameters</option>}
                  {params.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label} ({p.key})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tuning-metric" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Chart metric
                </label>
                <select
                  id="tuning-metric"
                  value={metricKey}
                  onChange={(e) => setMetricKey(e.target.value === "averageReturnPct" ? "averageReturnPct" : "hitRate")}
                  className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white"
                >
                  <option value="hitRate">Hit rate</option>
                  <option value="averageReturnPct">Average return</option>
                </select>
              </div>
            </div>

            <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
              Version {config.version} · Param set <code>{config.paramSetId ?? "none"}</code> · Feature flag{" "}
              <code>{config.featureFlag}</code>
            </p>
          </section>

          {params.length === 0 ? (
            <section className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-gray-200 dark:border-slate-700 text-sm text-gray-500 dark:text-gray-400">
              No approved parameters for this scope.
            </section>
          ) : (
            selected && (
              <section className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-gray-200 dark:border-slate-700 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{selected.label}</h2>
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {selected.unit} · from <code>{selected.source}</code> · affects {selected.affects.join(", ")}
                  </span>
                  {!selected.available && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-gray-300">
                      Unavailable (unknown bounds)
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label htmlFor="tuning-slider" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Value (slider) {selected.unit}
                    </label>
                    <input
                      id="tuning-slider"
                      type="range"
                      min={selected.min}
                      max={selected.max}
                      step={selected.step}
                      value={sliderValue}
                      disabled={disabledEditor}
                      onChange={(e) => setValueText(e.target.value)}
                      className="w-full"
                      aria-describedby="tuning-range-hint"
                    />
                    <p id="tuning-range-hint" className="text-xs text-gray-400 mt-1">
                      Range {selected.min}–{selected.max}, step {selected.step}
                    </p>
                  </div>
                  <div>
                    <label htmlFor="tuning-value" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Exact value {selected.unit}
                    </label>
                    <input
                      id="tuning-value"
                      type="number"
                      min={selected.min}
                      max={selected.max}
                      step={selected.step}
                      value={valueText}
                      disabled={disabledEditor}
                      onChange={(e) => setValueText(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white disabled:opacity-60"
                      aria-invalid={valueError !== null}
                      aria-describedby={valueError ? "tuning-value-error" : undefined}
                    />
                    {valueError && (
                      <p id="tuning-value-error" className="text-xs text-red-600 dark:text-red-400 mt-1">
                        {valueError} Original value kept: {selected.current}.
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={disabledEditor || !valueValid || busy || !config}
                    onClick={() =>
                      config &&
                      postAction("validate", {
                        scope,
                        values: valuesPayload(),
                        version: config.version,
                        reason: reason.trim() || undefined,
                      })
                    }
                    className="px-4 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Validate (dry run)
                  </button>
                  <span className="text-xs text-gray-400">
                    Server re-validates bounds and invariants; nothing is written.
                  </span>
                </div>
              </section>
            )
          )}

          <section className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-gray-200 dark:border-slate-700 space-y-4">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Performance &amp; sensitivity</h2>

            {!metrics || metrics.status === "insufficient-data" ? (
              <div data-testid="tuning-insufficient" className="rounded-lg border border-dashed border-gray-300 dark:border-slate-600 p-6 text-center">
                <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">INSUFFICIENT DATA</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {metrics?.reason ?? "Waiting for metrics."} No chart is drawn and no number is claimed.
                </p>
              </div>
            ) : (
              <div data-testid="tuning-chart" className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.3} />
                    <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Bar dataKey="value" fill="#2563eb" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}

            {/* Accessible table fallback for the chart */}
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <caption className="sr-only">Performance metrics for the selected scope</caption>
                <thead>
                  <tr className="text-left text-gray-500 dark:text-gray-400">
                    <th scope="col" className="py-1 pr-4 font-medium">Metric</th>
                    <th scope="col" className="py-1 font-medium">Value</th>
                  </tr>
                </thead>
                <tbody className="text-gray-900 dark:text-white">
                  <tr>
                    <td className="py-1 pr-4">Samples</td>
                    <td className="py-1">{metrics?.sampleCount ?? "—"}</td>
                  </tr>
                  <tr>
                    <td className="py-1 pr-4">Hit rate</td>
                    <td className="py-1">{formatPct(metrics?.hitRate)}</td>
                  </tr>
                  <tr>
                    <td className="py-1 pr-4">Average return</td>
                    <td className="py-1">{formatNum(metrics?.averageReturnPct, "%")}</td>
                  </tr>
                  <tr>
                    <td className="py-1 pr-4">Status</td>
                    <td className="py-1">{metrics?.status ?? "—"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {metrics?.status === "ok" && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Aggregate only; not attributable to a parameter version.
              </p>
            )}
          </section>

          <section className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-gray-200 dark:border-slate-700 space-y-4">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Apply / rollback</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Phase C only. Requires the tuning feature flag, an explicit confirmation and a reason.
            </p>

            <div>
              <label htmlFor="tuning-reason" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Reason (required for apply/rollback)
              </label>
              <textarea
                id="tuning-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white"
              />
            </div>

            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="rounded border-gray-300"
              />
              I confirm this manual change
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!canSubmitAction}
                onClick={() =>
                  config &&
                  postAction("apply", {
                    scope,
                    values: valuesPayload(),
                    version: config.version,
                    reason: reason.trim(),
                    confirm: true,
                  })
                }
                className="px-4 py-2 text-sm rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Apply
              </button>

              <input
                type="text"
                aria-label="Target param set ID to roll back to"
                placeholder="Target param set ID"
                value={rollbackTarget}
                onChange={(e) => setRollbackTarget(e.target.value.trim())}
                className="px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white"
              />
              <button
                type="button"
                disabled={!canSubmitAction || rollbackTarget === ""}
                onClick={() =>
                  config &&
                  postAction("rollback", {
                    scope,
                    targetParamSetId: rollbackTarget,
                    version: config.version,
                    reason: reason.trim(),
                    confirm: true,
                  })
                }
                className="px-4 py-2 text-sm rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Rollback
              </button>
            </div>

            {notice && (
              <p role="status" className="text-sm text-green-700 dark:text-green-300">
                {notice}
              </p>
            )}
            {actionError && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {actionError}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
