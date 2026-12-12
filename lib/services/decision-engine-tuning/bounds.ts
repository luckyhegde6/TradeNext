// lib/services/decision-engine-tuning/bounds.ts
// Pure server-side bounds/invariant validation (Spec 50 §4B).

import type { DecisionParam, Result, TuningError } from "./types";

function fail(field: string, message: string): Result<number, TuningError[]> {
  return { ok: false, error: [{ field, message }] };
}

/** Validate one numeric value against an approved param's bounds. */
export function validateParamValue(
  param: DecisionParam,
  value: unknown,
): Result<number, TuningError[]> {
  if (!param.available) return fail(param.key, "Parameter has no approved bounds");
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(param.key, "Value must be a finite number");
  }
  if (param.min >= param.max) return fail(param.key, "Invalid bounds: min must be less than max");
  if (value < param.min || value > param.max) {
    return fail(param.key, `Value must be between ${param.min} and ${param.max}`);
  }
  return { ok: true, value };
}

/**
 * Validate a partial values map against the approved inventory.
 * Unknown/extra keys are rejected; invariant pairs are checked when present.
 */
export function validateParamSet(
  values: Record<string, unknown>,
  inventory: DecisionParam[],
): Result<Record<string, number>, TuningError[]> {
  const entries = Object.entries(values ?? {});
  if (entries.length === 0) {
    return { ok: false, error: [{ field: "values", message: "At least one parameter is required" }] };
  }

  const byKey = new Map(inventory.map((p) => [p.key, p]));
  const errors: TuningError[] = [];
  const out: Record<string, number> = {};

  for (const [key, raw] of entries) {
    const param = byKey.get(key);
    if (!param) {
      errors.push({ field: key, message: "Unknown parameter" });
      continue;
    }
    const res = validateParamValue(param, raw);
    if (res.ok) out[key] = res.value;
    else errors.push(...res.error);
  }

  const min = out.FALLBACK_MIN_CONFIDENCE;
  const max = out.FALLBACK_MAX_CONFIDENCE;
  if (min !== undefined && max !== undefined && min >= max) {
    errors.push({ field: "FALLBACK_MAX_CONFIDENCE", message: "Max confidence must exceed min confidence" });
  }

  return errors.length > 0 ? { ok: false, error: errors } : { ok: true, value: out };
}
