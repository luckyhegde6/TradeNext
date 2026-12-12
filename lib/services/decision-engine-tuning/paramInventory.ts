// lib/services/decision-engine-tuning/paramInventory.ts
// Allow-list of prediction parameters that exist as exported constants today.
// Only real exported constants are listed; unknown values are not guessed.

import {
  FALLBACK_MAX_CONFIDENCE,
  FALLBACK_MIN_CONFIDENCE,
} from "@/lib/services/ai/fallbackAnalysis";
import { DIRECTION_DEFAULTS } from "@/lib/services/recommendationLevelEvaluator";
import type { DecisionParam, TuningScope } from "./types";

const APPROVED_PARAMS: Omit<DecisionParam, "available">[] = [
  {
    key: "FALLBACK_MIN_CONFIDENCE",
    label: "Fallback min confidence",
    unit: "%",
    source: "lib/services/ai/fallbackAnalysis.ts",
    affects: ["daily", "swing"],
    current: FALLBACK_MIN_CONFIDENCE,
    baseline: 40,
    min: 0,
    max: 100,
    step: 1,
    default: 40,
  },
  {
    key: "FALLBACK_MAX_CONFIDENCE",
    label: "Fallback max confidence",
    unit: "%",
    source: "lib/services/ai/fallbackAnalysis.ts",
    affects: ["daily", "swing"],
    current: FALLBACK_MAX_CONFIDENCE,
    baseline: 65,
    min: 0,
    max: 100,
    step: 1,
    default: 65,
  },
  {
    key: "DIRECTION_DEFAULT_TARGET_PCT",
    label: "Default target %",
    unit: "%",
    source: "lib/services/recommendationLevelEvaluator.ts",
    affects: ["daily", "swing"],
    current: DIRECTION_DEFAULTS.BUY.targetPct * 100,
    baseline: 10,
    min: 1,
    max: 30,
    step: 0.5,
    default: 10,
  },
  {
    key: "DIRECTION_DEFAULT_STOP_LOSS_PCT",
    label: "Default stop-loss %",
    unit: "%",
    source: "lib/services/recommendationLevelEvaluator.ts",
    affects: ["daily", "swing"],
    current: DIRECTION_DEFAULTS.BUY.stopLossPct * 100,
    baseline: 5,
    min: 1,
    max: 20,
    step: 0.5,
    default: 5,
  },
];

function hasValidBounds(p: Omit<DecisionParam, "available">): boolean {
  return (
    Number.isFinite(p.min) &&
    Number.isFinite(p.max) &&
    Number.isFinite(p.step) &&
    p.step > 0 &&
    p.min < p.max &&
    Number.isFinite(p.current) &&
    p.current >= p.min &&
    p.current <= p.max
  );
}

/** Approved params for a scope (or all). Unknown/invalid bounds are unavailable, never guessed. */
export function getParamInventory(scope?: TuningScope): DecisionParam[] {
  return APPROVED_PARAMS.filter((p) => !scope || p.affects.includes(scope)).map((p) => ({
    ...p,
    available: hasValidBounds(p),
  }));
}

/** Look up one approved param by key; undefined when not on the allow-list. */
export function getParamByKey(key: string): DecisionParam | undefined {
  return getParamInventory().find((p) => p.key === key);
}
