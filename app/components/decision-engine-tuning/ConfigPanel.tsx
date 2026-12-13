"use client";

// Spec 50 §8 + Spec 54 T5: scoped parameter editor, version history and the
// guarded apply/rollback actions. Owns its fetch so the rest of the page stays
// usable when config is slow or failing.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DecisionParam, TuningScope } from "@/lib/services/decision-engine-tuning/types";
import { useApiData } from "./api";

interface ConfigHistoryEntry {
  id: string;
  version: number;
  status?: string;
}

interface ConfigData {
  version: number;
  paramSetId: string | null;
  params: DecisionParam[];
  scope: TuningScope;
  featureFlag: "disabled" | "enabled";
  /** Optional version history; falls back to the current set when absent. */
  history?: ConfigHistoryEntry[];
}

type Preset = "current" | "default" | "baseline" | "custom";

const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: "current", label: "Current" },
  { key: "default", label: "Default" },
  { key: "baseline", label: "Baseline" },
  { key: "custom", label: "Custom" },
];

interface Props {
  scope: TuningScope;
  onState?: (patch: Record<string, unknown>) => void;
}

export default function ConfigPanel({ scope, onState }: Props) {
  const { data: config, loading, error, reload } = useApiData<ConfigData>(
    `/api/admin/decision-engine-tuning/config?scope=${scope}`,
  );

  const [selectedKey, setSelectedKey] = useState("");
  const [preset, setPreset] = useState<Preset>("current");
  const [valueText, setValueText] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const params = config?.params ?? [];
  const selected = useMemo(
    () => params.find((p) => p.key === selectedKey) ?? params[0],
    [params, selectedKey],
  );
  const readOnly = config?.featureFlag !== "enabled";

  // Keep the selection valid when the scope changes.
  useEffect(() => {
    setSelectedKey((prev) =>
      params.some((p) => p.key === prev) ? prev : params[0]?.key ?? "",
    );
  }, [params]);

  // Reset the editor when the selected parameter changes (never clamp silently).
  useEffect(() => {
    setPreset("current");
    setValueText(selected ? String(selected.current) : "");
  }, [selected]);

  useEffect(() => {
    setRollbackTarget(config?.paramSetId ?? "");
  }, [config?.paramSetId]);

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

  const historyOptions = useMemo<ConfigHistoryEntry[]>(() => {
    if (config?.history && config.history.length > 0) return config.history;
    return config?.paramSetId
      ? [{ id: config.paramSetId, version: config.version, status: "active" }]
      : [];
  }, [config]);

  useEffect(() => {
    onState?.({
      version: config?.version ?? null,
      paramSetId: config?.paramSetId ?? null,
      featureFlag: config?.featureFlag ?? "disabled",
      selectedParam: selected
        ? {
            key: selected.key,
            current: selected.current,
            preset,
            pendingValue: valueValid ? parsedValue : null,
          }
        : null,
      rollbackTarget: rollbackTarget || null,
      params: params.map((p) => ({
        key: p.key,
        current: p.current,
        min: p.min,
        max: p.max,
        available: p.available,
      })),
    });
  }, [onState, config, selected, preset, valueValid, parsedValue, rollbackTarget, params]);

  const applyPreset = (next: Preset) => {
    setPreset(next);
    if (!selected) return;
    if (next === "current") setValueText(String(selected.current));
    else if (next === "default") setValueText(String(selected.default));
    else if (next === "baseline") setValueText(String(selected.baseline));
  };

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
        const json: {
          success?: boolean;
          error?: string;
          data?: { violations?: Array<{ field: string; message: string }> };
        } | null = await res.json().catch(() => null);
        const violations = json?.data?.violations ?? [];
        if (!res.ok || json?.success === false || violations.length > 0) {
          const detail = violations.length
            ? violations.map((v) => `${v.field}: ${v.message}`).join("; ")
            : json?.error || `Request failed (HTTP ${res.status})`;
          throw new Error(detail);
        }
        setNotice(
          `${path === "validate" ? "Validation" : path === "apply" ? "Apply" : "Rollback"} succeeded (HTTP ${res.status}).`,
        );
        if (path !== "validate") reload();
      } catch (e: unknown) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );

  const canSubmitAction =
    !readOnly && config !== null && reason.trim() !== "" && confirmed && valueValid && !busy;

  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true" data-testid="tuning-loading">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-20 rounded-lg bg-gray-100 dark:bg-slate-800 animate-pulse" />
        ))}
      </div>
    );
  }

  if (error || !config) {
    return (
      <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4" role="alert">
        <p className="text-sm text-red-700 dark:text-red-300">
          Could not load tuning data: {error ?? "No configuration returned."}
        </p>
        <button
          type="button"
          onClick={reload}
          className="mt-2 px-3 py-1.5 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-gray-200 dark:border-slate-700 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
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
            <label htmlFor="tuning-preset" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Value preset
            </label>
            <select
              id="tuning-preset"
              value={preset}
              onChange={(e) => applyPreset(e.target.value as Preset)}
              disabled={!selected || !selected.available}
              className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white disabled:opacity-60"
            >
              {PRESETS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.key === "custom" ? p.label : `${p.label} (${selected ? selected[p.key] : "—"})`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="tuning-history" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Version history (rollback target)
            </label>
            <select
              id="tuning-history"
              value={rollbackTarget}
              onChange={(e) => setRollbackTarget(e.target.value)}
              disabled={historyOptions.length === 0}
              className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white disabled:opacity-60"
            >
              {historyOptions.length === 0 && <option value="">No applied versions</option>}
              {historyOptions.map((h) => (
                <option key={h.id} value={h.id}>
                  v{h.version} · {h.id}
                  {h.status ? ` · ${h.status}` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        <p className="text-xs text-gray-500 dark:text-gray-400">
          Version {config.version} · Param set <code>{config.paramSetId ?? "none"}</code> · Feature flag{" "}
          <code>{config.featureFlag}</code> · Scope <code>{config.scope}</code>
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
                  onChange={(e) => {
                    setValueText(e.target.value);
                    setPreset("custom");
                  }}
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
                  onChange={(e) => {
                    setValueText(e.target.value);
                    setPreset("custom");
                  }}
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
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Apply / rollback</h2>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Requires the tuning feature flag, an explicit confirmation and a reason. Scoped to{" "}
          <code>{scope}</code>.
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
            Rollback to selected version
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
    </div>
  );
}
