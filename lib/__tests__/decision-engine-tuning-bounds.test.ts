// lib/__tests__/decision-engine-tuning-bounds.test.ts
// Spec 50 §12: approved inventory + pure bounds/invariants.

import { getParamInventory, getParamByKey } from "@/lib/services/decision-engine-tuning/paramInventory";
import { validateParamSet, validateParamValue } from "@/lib/services/decision-engine-tuning/bounds";

describe("decision-engine-tuning paramInventory", () => {
  it("returns only approved keys, all with valid bounds", () => {
    const params = getParamInventory();
    expect(params.map((p) => p.key)).toEqual([
      "FALLBACK_MIN_CONFIDENCE",
      "FALLBACK_MAX_CONFIDENCE",
      "DIRECTION_DEFAULT_TARGET_PCT",
      "DIRECTION_DEFAULT_STOP_LOSS_PCT",
    ]);
    for (const p of params) {
      expect(p.available).toBe(true);
      expect(p.min).toBeLessThan(p.max);
      expect(p.current).toBeGreaterThanOrEqual(p.min);
      expect(p.current).toBeLessThanOrEqual(p.max);
      expect(p.source).toMatch(/^lib\//);
    }
  });

  it("filters by scope and disables unknown params", () => {
    expect(getParamInventory("daily").every((p) => p.affects.includes("daily"))).toBe(true);
    expect(getParamInventory("swing").every((p) => p.affects.includes("swing"))).toBe(true);
    expect(getParamByKey("NOT_A_REAL_PARAM")).toBeUndefined();
  });
});

describe("decision-engine-tuning bounds", () => {
  const minConf = getParamByKey("FALLBACK_MIN_CONFIDENCE")!;
  const maxConf = getParamByKey("FALLBACK_MAX_CONFIDENCE")!;

  it("rejects NaN, Infinity, wrong type and out-of-range", () => {
    expect(validateParamValue(minConf, NaN).ok).toBe(false);
    expect(validateParamValue(minConf, Infinity).ok).toBe(false);
    expect(validateParamValue(minConf, "45").ok).toBe(false);
    expect(validateParamValue(minConf, -1).ok).toBe(false);
    expect(validateParamValue(minConf, 101).ok).toBe(false);
  });

  it("accepts an in-range value", () => {
    expect(validateParamValue(minConf, 45)).toEqual({ ok: true, value: 45 });
  });

  it("rejects empty, unknown and extra keys", () => {
    expect(validateParamSet({}, getParamInventory()).ok).toBe(false);
    const unknown = validateParamSet({ NOPE: 1 }, getParamInventory());
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error[0].field).toBe("NOPE");
  });

  it("rejects min >= max and accepts a valid pair", () => {
    const bad = validateParamSet(
      { FALLBACK_MIN_CONFIDENCE: 70, FALLBACK_MAX_CONFIDENCE: 65 },
      getParamInventory(),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.some((e) => e.message.includes("exceed min"))).toBe(true);

    const good = validateParamSet(
      { [minConf.key]: 42, [maxConf.key]: 72 },
      getParamInventory(),
    );
    expect(good).toEqual({
      ok: true,
      value: { FALLBACK_MIN_CONFIDENCE: 42, FALLBACK_MAX_CONFIDENCE: 72 },
    });
  });
});
