// lib/services/ai/modelChain.ts
// PURE module — ZERO imports. Shared fallback-model ordering for AI agents.
//
// The primary model (config.model) is flaky in production (free-tier
// OpenRouter routes routinely 404/time out — the root cause of the prod
// all-HOLD runs since Jul 19). Every AI call site (recommendation-agent,
// swing-agent, ipoAnalysisService) tries the primary first, then these
// fallback routes, so one dead model no longer kills a whole batch.

/** Fallback routes probed in order when the configured model fails. The first two
 * are OpenRouter auto-router routes (may 402 on credit-exhausted accounts); the
 * specific free model below is a known-working daily-free route that does not
 * require credits, so it is tried last as a final fallback. */
export const AI_FALLBACK_MODELS = [
  "openrouter/free",
  "openrouter/auto",
  "google/gemma-4-31b-it:free",
] as const;

/**
 * Primary + fallbacks as a deduped chain (empty primary dropped). The primary
 * model gets its full retry budget; each fallback is tried once (they are
 * last-resort routes — the caller's deadline bounds total latency).
 */
export function modelFallbackChain(primary?: string | null): string[] {
  // The fallback list is OpenRouter-specific model ids. For another provider
  // (Spec 48 `AI_PROVIDER`) requesting them would 404, so only the primary is
  // used there (or an explicit AI_FALLBACK_MODELS CSV). Read directly to keep
  // this module import-free.
  const provider = (process.env.AI_PROVIDER || "openrouter").trim().toLowerCase();
  const configured = (process.env.AI_FALLBACK_MODELS || "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const fallbacks =
    provider === "openrouter" || provider === ""
      ? AI_FALLBACK_MODELS
      : configured;

  const chain: string[] = [];
  const seen = new Set<string>();
  for (const m of [primary, ...fallbacks]) {
    if (!m) continue;
    if (seen.has(m)) continue;
    seen.add(m);
    chain.push(m);
  }
  return chain;
}
