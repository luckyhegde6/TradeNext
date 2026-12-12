// lib/services/decision-engine-tuning/types.ts
// Spec 50 shared types for the Decision Engine Tuning admin surface.
// PROPOSED DEFAULT values accepted 2026-12-12; no schema change.

export type TuningScope = "daily" | "swing";

/** One approved prediction parameter, sourced from real code constants. */
export interface DecisionParam {
  key: string;
  label: string;
  unit: string;
  source: string;
  affects: TuningScope[];
  current: number;
  baseline: number;
  min: number;
  max: number;
  step: number;
  default: number;
  /** False when bounds/units are unknown or invalid -> UI disables the control. */
  available: boolean;
}

export interface ParamSet {
  id: string;
  version: number;
  values: Record<string, number>;
  baselineId: string | null;
  reason: string;
  createdBy: number;
  createdAt: string;
  status: "active" | "superseded" | "rejected";
}

/** The persisted KV shape under Secret.name = "decision_engine_tuning". */
export interface TuningConfig {
  currentParamSetId: string | null;
  paramSets: Record<string, ParamSet>;
  version: number;
  values: Record<string, number>;
  baselineId: string | null;
  reason: string;
  createdBy: number;
  createdAt: string;
  status: "active" | "empty";
}

export interface EvaluationMetrics {
  scope: TuningScope;
  paramSetId?: string;
  sampleCount: number;
  hitRate?: number;
  averageReturnPct?: number;
  status: "ok" | "insufficient-data";
  reason?: string;
}

export interface SensitivityResult {
  paramKey: string;
  scenario: string;
  points: Array<{ value: number; hitRate: number; averageReturnPct: number }>;
  status: "ok" | "insufficient-data";
  reason?: string;
}

export interface TuningError {
  field: string;
  message: string;
}

export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export const TUNING_SECRET_NAME = "decision_engine_tuning";

/** Aggregate statuses that can carry a realized outcome (verified repo spellings). */
export const TERMINAL_STATUSES = ["target_achieved", "stop_loss_hit", "expired", "closed"] as const;

/** Statuses that never count toward a metric denominator. */
export const EXCLUDED_STATUSES = ["pending", "running", "skipped", "active", "tracking"] as const;
