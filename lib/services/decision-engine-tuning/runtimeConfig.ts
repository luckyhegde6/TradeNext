// lib/services/decision-engine-tuning/runtimeConfig.ts
// Spec 54 T2: in-memory runtime snapshot of the active tuning values.
//
// Leaf module on purpose: it imports nothing from the tuning module at module
// load, so the pure consumers (fallbackAnalysis -> recommendationLevelEvaluator)
// can import it without creating an import cycle through paramInventory.
// Persistence and the param inventory are loaded lazily inside a refresh.
//
// Synchronous getters read the snapshot only (no DB read per AI call); a stale
// snapshot triggers ONE in-flight background refresh per scope. Any error falls
// back to caller defaults and logs at most one warning per TTL.

import logger from "@/lib/logger";
import type { TuningScope } from "./types";

export const RUNTIME_TTL_MS = 60_000;

export interface RuntimeTuningSnapshot {
  scope: TuningScope;
  paramSetId: string | null;
  version: number;
  values: Record<string, number>;
  loadedAt: number;
  source: "db" | "defaults";
}

const snapshots: Partial<Record<TuningScope, RuntimeTuningSnapshot>> = {};
const inFlight: Partial<Record<TuningScope, Promise<void>>> = {};

function defaultsSnapshot(scope: TuningScope): RuntimeTuningSnapshot {
  return {
    scope,
    paramSetId: null,
    version: 0,
    values: {},
    loadedAt: Date.now(),
    source: "defaults",
  };
}

async function loadSnapshot(scope: TuningScope): Promise<void> {
  try {
    const { isTuningEnabled, readTuningConfig } = await import("./persistence");
    if (!isTuningEnabled()) {
      snapshots[scope] = defaultsSnapshot(scope);
      return;
    }

    const config = await readTuningConfig(scope);
    const values: Record<string, number> = {};
    if (config) {
      const { getParamByKey } = await import("./paramInventory");
      for (const [key, raw] of Object.entries(config.values ?? {})) {
        const param = getParamByKey(key);
        // Unknown keys, other scopes' params and out-of-bounds values are ignored.
        if (!param || !param.available || !param.affects.includes(scope)) continue;
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < param.min || raw > param.max) continue;
        values[key] = raw;
      }
    }

    snapshots[scope] = {
      scope,
      paramSetId: config?.currentParamSetId ?? null,
      version: config?.version ?? 0,
      values,
      loadedAt: Date.now(),
      source: config ? "db" : "defaults",
    };
  } catch (error) {
    // Fail safe: defaults win, and loadedAt stops a retry storm for one TTL.
    snapshots[scope] = defaultsSnapshot(scope);
    logger.warn({
      msg: "Decision tuning runtime snapshot unavailable; using defaults",
      scope,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Refresh one scope; concurrent callers share the single in-flight read. */
export function refreshRuntimeSnapshot(scope: TuningScope): Promise<void> {
  const existing = inFlight[scope];
  if (existing) return existing;
  const promise = loadSnapshot(scope).finally(() => {
    if (inFlight[scope] === promise) delete inFlight[scope];
  });
  inFlight[scope] = promise;
  return promise;
}

/**
 * Synchronous read used by pure consumers. Returns the tuned value when a fresh
 * snapshot holds an approved value, else `fallback`. Never awaits and never hits
 * the DB itself; a stale snapshot schedules one background refresh.
 */
export function getRuntimeParam(key: string, scope: TuningScope, fallback: number): number {
  const snapshot = snapshots[scope];
  if (!snapshot || Date.now() - snapshot.loadedAt >= RUNTIME_TTL_MS) {
    void refreshRuntimeSnapshot(scope);
  }
  const value = snapshot?.values[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Test-only: drop snapshots and in-flight refreshes. */
export function __resetRuntimeConfigForTests(): void {
  for (const scope of ["daily", "swing"] as const) {
    delete snapshots[scope];
    delete inFlight[scope];
  }
}
