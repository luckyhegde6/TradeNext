"use client";

// Spec 54 T5: Daily | Swing tuning surface. Panels (config, analytics,
// drilldown, Swing lists) each own their fetch state so one failure never
// blanks the page. WebMCP tools stay read-only.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { TuningScope } from "@/lib/services/decision-engine-tuning/types";
import AnalyticsSection from "./AnalyticsSection";
import ConfigPanel from "./ConfigPanel";
import SwingSection from "./SwingSection";

type ModelContext = {
  registerTool?: (tool: unknown, options?: { signal?: AbortSignal }) => unknown;
};

const SCOPES: TuningScope[] = ["daily", "swing"];

export default function DecisionEngineTuningClient() {
  const [scope, setScope] = useState<TuningScope>("daily");

  // Deep link (?scope=swing) is read once; tabs stay the source of truth after.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("scope");
    if (fromUrl === "daily" || fromUrl === "swing") setScope(fromUrl);
  }, []);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = SCOPES.indexOf(scope);
    const delta = event.key === "ArrowRight" ? 1 : SCOPES.length - 1;
    setScope(SCOPES[(index + delta) % SCOPES.length]);
  };

  const stateRef = useRef<Record<string, unknown>>({});
  const updateState = useCallback((patch: Record<string, unknown>) => {
    stateRef.current = { ...stateRef.current, ...patch };
  }, []);

  useEffect(() => {
    updateState({ scope });
  }, [updateState, scope]);

  // WebMCP: small read-only tool surface, feature-detected (no writes, no secrets).
  useEffect(() => {
    const mc = (document as unknown as { modelContext?: ModelContext }).modelContext;
    if (!mc?.registerTool) return;
    const ac = new AbortController();
    mc.registerTool(
      {
        name: "get_decision_tuning_state",
        description:
          "Read the current Decision Engine Tuning admin state: scope, parameter inventory, feature-flag state, selected preset and analytics status. Read-only.",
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

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Decision Engine Tuning</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Daily + Swing prediction parameters, analytics and signals.
          </p>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Tuning scope"
        className="flex gap-1 border-b border-gray-200 dark:border-slate-700"
      >
        {SCOPES.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            id={`scope-tab-${s}`}
            aria-selected={scope === s}
            aria-controls={`scope-panel-${s}`}
            tabIndex={scope === s ? 0 : -1}
            onClick={() => setScope(s)}
            onKeyDown={onTabKeyDown}
            className={`px-4 py-2 text-sm font-medium rounded-t-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              scope === s
                ? "bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 border border-gray-200 dark:border-slate-700 border-b-0"
                : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            }`}
          >
            {s === "daily" ? "Daily" : "Swing"}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`scope-panel-${scope}`}
        aria-labelledby={`scope-tab-${scope}`}
        className="space-y-6"
      >
        <ConfigPanel scope={scope} onState={updateState} />
        <AnalyticsSection scope={scope} onState={updateState} />
        {scope === "swing" && <SwingSection />}
      </div>
    </div>
  );
}
