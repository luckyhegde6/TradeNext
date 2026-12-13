"use client";

// Spec 54 T5: Daily | Swing tuning surface. Panels (config, analytics,
// drilldown, Swing lists) each own their fetch state so one failure never
// blanks the page. WebMCP tools stay read-only.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { TuningScope } from "@/lib/services/decision-engine-tuning/types";
import AnalyticsSection from "./AnalyticsSection";
import ConfigPanel from "./ConfigPanel";
import ScanWorkflowSection from "./ScanWorkflowSection";
import SwingSection from "./SwingSection";

type ModelContext = {
  registerTool?: (tool: unknown, options?: { signal?: AbortSignal }) => unknown;
};

const TABS = ["daily", "swing", "scan"] as const;
type Tab = (typeof TABS)[number];

const TAB_LABEL: Record<Tab, string> = {
  daily: "Daily",
  swing: "Swing",
  scan: "Scan Workflow",
};

export default function DecisionEngineTuningClient() {
  const [tab, setTab] = useState<Tab>("daily");
  // Daily/Swing panels keep their tuning scope; Scan Workflow is a separate tab.
  const tuningScope: TuningScope = tab === "swing" ? "swing" : "daily";

  // Deep link (?scope=swing) is read once; tabs stay the source of truth after.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("scope");
    if (fromUrl === "daily" || fromUrl === "swing") setTab(fromUrl);
  }, []);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = TABS.indexOf(tab);
    const delta = event.key === "ArrowRight" ? 1 : TABS.length - 1;
    setTab(TABS[(index + delta) % TABS.length]);
  };

  const stateRef = useRef<Record<string, unknown>>({});
  const updateState = useCallback((patch: Record<string, unknown>) => {
    stateRef.current = { ...stateRef.current, ...patch };
  }, []);

  useEffect(() => {
    updateState({ scope: tab });
  }, [updateState, tab]);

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
          setTab(next);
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
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`scope-tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`scope-panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={onTabKeyDown}
            className={`px-4 py-2 text-sm font-medium rounded-t-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              tab === t
                ? "bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 border border-gray-200 dark:border-slate-700 border-b-0"
                : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            }`}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`scope-panel-${tab}`}
        aria-labelledby={`scope-tab-${tab}`}
        className="space-y-6"
      >
        {tab === "scan" ? (
          <ScanWorkflowSection />
        ) : (
          <>
            <ConfigPanel scope={tuningScope} onState={updateState} />
            <AnalyticsSection scope={tuningScope} onState={updateState} />
            {tuningScope === "swing" && <SwingSection />}
          </>
        )}
      </div>
    </div>
  );
}
