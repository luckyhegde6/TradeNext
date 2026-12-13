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

/** Spec 54: scoped KV shape stored in Secret.metadata (no schema change). */
export const TUNING_SHAPE_VERSION = 2;
/** Superseded param sets kept per scope; history is human-applied and bounded. */
export const TUNING_MAX_PARAM_SETS = 50;

export interface ScopedTuningState {
  shapeVersion: typeof TUNING_SHAPE_VERSION;
  scopes: Record<TuningScope, TuningConfig>;
}

/** One headline number on the tuning analytics surface. */
export interface StatusCard {
  key: string;
  label: string;
  value: number;
}

/** One IST-day bucket. Swing points are a posted-day cohort, not transitions. */
export interface SeriesPoint {
  date: string;
  runs?: number;
  active?: number;
  targetHit?: number;
  stopHit?: number;
  expired?: number;
  hitRate?: number;
  avgReturnPct?: number;
}

export interface AnalyticsResponse {
  scope: TuningScope;
  cards: StatusCard[];
  series: SeriesPoint[];
  seriesKind: "daily-transitions" | "swing-cohort";
  attribution: "aggregate" | "window-approximate";
  window?: { paramSetId: string; from: string; to: string | null };
  status: "ok" | "insufficient-data";
  reason?: string;
}

export interface DrilldownRow {
  id: string;
  symbol: string;
  status: string;
  entryPrice: number | null;
  currentPrice: number | null;
  targetPrice: number | null;
  stopLoss: number | null;
  returnPercent: number | null;
  confidence: number | null;
  analysisMode: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface DrilldownResponse {
  scope: TuningScope;
  rows: DrilldownRow[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** Aggregate statuses that can carry a realized outcome (verified repo spellings). */
export const TERMINAL_STATUSES = ["target_achieved", "stop_loss_hit", "expired", "closed"] as const;

/** Statuses that never count toward a metric denominator. */
export const EXCLUDED_STATUSES = ["pending", "running", "skipped", "active", "tracking"] as const;
