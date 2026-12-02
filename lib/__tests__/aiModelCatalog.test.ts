/**
 * AI model catalog tests — builtin (non-removable) vs editable catalog
 * separation, plus the sync-guard that keeps `BUILTIN_MODEL_IDS` matching
 * the AI fallback chain (`AI_FALLBACK_MODELS` in `lib/services/ai/modelChain.ts`).
 */
import {
  BUILTIN_MODELS,
  BUILTIN_MODEL_IDS,
  AVAILABLE_MODELS,
  DEFAULT_MODEL,
  isValidModel,
} from "@/lib/services/ai/config";
import { AI_FALLBACK_MODELS } from "@/lib/services/ai/modelChain";

describe("AI model catalog — builtins vs editable catalog", () => {
  it("default model exists in the live OpenRouter catalog", () => {
    expect(DEFAULT_MODEL).toBe("openrouter/free");
    expect([...BUILTIN_MODEL_IDS, ...AVAILABLE_MODELS.map((m) => m.id)]).toContain(DEFAULT_MODEL);
  });

  it("sync-guard: BUILTIN_MODEL_IDS matches the AI fallback chain", () => {
    expect([...BUILTIN_MODEL_IDS].sort()).toEqual([...AI_FALLBACK_MODELS].sort());
  });

  it("defines exactly the three non-removable built-ins with full metadata", () => {
    expect(BUILTIN_MODELS).toHaveLength(3);
    expect(BUILTIN_MODEL_IDS).toEqual([
      "openrouter/free",
      "openrouter/auto",
      "google/gemma-4-31b-it:free",
    ]);
    for (const m of BUILTIN_MODELS) {
      expect(m.id).toBeTruthy();
      expect(m.name).toBeTruthy();
      expect(m.description).toBeTruthy();
      expect(m.contextLength).toBeGreaterThan(0);
      expect(m.billingPeriod).toBeTruthy();
    }
  });

  it("the editable catalog does not contain any built-in", () => {
    const catalogIds = AVAILABLE_MODELS.map((m) => m.id);
    for (const builtin of BUILTIN_MODEL_IDS) {
      expect(catalogIds).not.toContain(builtin);
    }
    // Only one free tool-capable model remains in the live catalog besides the
    // built-ins — gemma-31b is builtin, gemma-26b stays editable.
    expect(AVAILABLE_MODELS.map((m) => m.id)).toEqual([
      "google/gemma-4-26b-a4b-it:free",
    ]);
  });

  it("isValidModel accepts builtins and catalog ids, rejects everything else", () => {
    expect(isValidModel("openrouter/free")).toBe(true);
    expect(isValidModel("openrouter/auto")).toBe(true);
    expect(isValidModel(AVAILABLE_MODELS[0].id)).toBe(true);
    expect(isValidModel("org/not-a-real-model")).toBe(false);
    expect(isValidModel("openrouter/does-not-exist")).toBe(false);
    expect(isValidModel("")).toBe(false);
  });
});