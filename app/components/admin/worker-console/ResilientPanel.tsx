"use client";

import React from "react";
import clsx from "clsx";

export type PanelState = "loading" | "ok" | "empty" | "error" | "unavailable" | "degraded" | "stale";

export interface ResilientPanelProps {
  title: string;
  state: PanelState;
  error?: string | null;
  onRetry?: () => void;
  source?: "live" | "mirror" | "unknown";
  freshnessMs?: number | null;
  children?: React.ReactNode;
}

export type BadgeKind =
  | "idle"
  | "standby"
  | "not-started"
  | "running"
  | "unknown"
  | "live"
  | "mirror"
  | "stale";

const BADGE_TONE: Record<BadgeKind, string> = {
  idle: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300",
  standby: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300",
  "not-started": "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300",
  unknown: "bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400",
  running: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  live: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  mirror: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  stale: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
};

export function StatusBadge({ kind }: { kind: BadgeKind }): React.ReactElement {
  return (
    <span
      className={clsx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", BADGE_TONE[kind])}
    >
      {kind === "not-started" ? "not started" : kind}
    </span>
  );
}

function formatAge(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 3_600_000)}h`;
}

export function ResilientPanel({
  title,
  state,
  error,
  onRetry,
  source = "unknown",
  freshnessMs = null,
  children,
}: ResilientPanelProps): React.ReactElement {
  const headingId = React.useId();
  const isStale = state === "degraded" || state === "stale";

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={state === "loading"}
      className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-gray-900"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {title}
        </h2>
        {isStale && <StatusBadge kind={source === "live" ? "live" : source === "mirror" ? "mirror" : "stale"} />}
      </div>

      {state === "loading" && (
        <div role="status" className="space-y-2">
          <span className="sr-only">Loading</span>
          <div className="h-4 w-1/3 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
        </div>
      )}

      {state === "empty" && <p className="text-sm text-gray-500 dark:text-gray-400">No data</p>}

      {state === "error" && (
        <div className="space-y-2">
          <p className="text-sm text-red-600 dark:text-red-400">{error || "Could not load data"}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-300"
            >
              Retry
            </button>
          )}
          {children}
        </div>
      )}

      {state === "unavailable" && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-gray-500 dark:text-gray-400">UNKNOWN / unavailable</p>
          {error && <p className="text-xs text-gray-500 dark:text-gray-400">{error}</p>}
        </div>
      )}

      {isStale && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            {source === "live" ? "live" : source === "mirror" ? "mirror" : "unknown"}
            {freshnessMs != null ? ` · ${formatAge(freshnessMs)} old` : ""}
          </p>
          {error && <p className="text-xs text-gray-500 dark:text-gray-400">{error}</p>}
          {children}
        </div>
      )}

      {state === "ok" && <div>{children}</div>}
    </section>
  );
}
