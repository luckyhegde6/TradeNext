/**
 * AI Agent configuration.
 * Model selection and provider settings, configurable by admin.
 *
 * Models are FREE on OpenRouter. Prefer WEEKLY free models (higher quotas)
 * over daily free models (which hit rate limits quickly).
 * See: https://openrouter.ai/models?order=pricing-low-to-high
 */
import logger from "@/lib/logger";

/**
 * Default model — validated against the live OpenRouter `/models` catalog.
 *
 * IMPORTANT (2026-08-11): `tencent/hy3:free` and `qwen/qwen3-next-80b-a3b-instruct:free`
 * DO NOT exist on OpenRouter and return HTTP 404. Pick a default from the catalog
 * below; run `curl https://openrouter.ai/api/v1/models` to re-validate.
 */
// Default to OpenRouter's free auto-router (user decision 2026-11-30): the
// concrete model is selected by admin config / env (AI_MODEL) from whatever is
// available in the live catalog. Keep builtins + AI_FALLBACK_MODELS in sync.
export const DEFAULT_MODEL = "openrouter/free";

// ─── Provider endpoint (Spec 48) ──────────────────────────────────────────
// Plug-and-play AI backend: any OpenAI-compatible endpoint. The default is
// OpenRouter, so an unset environment behaves exactly as before.

export type AiProvider =
  | "openrouter"
  | "gemini"
  | "groq"
  | "cerebras"
  | "mistral"
  | "together"
  | "huggingface"
  | "ollama"
  | "custom";

/** Known OpenAI-compatible endpoints, by preset name. */
export const AI_PROVIDER_PRESETS: Record<Exclude<AiProvider, "custom">, string> = {
  openrouter: "https://openrouter.ai/api/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  groq: "https://api.groq.com/openai/v1",
  cerebras: "https://api.cerebras.ai/v1",
  mistral: "https://api.mistral.ai/v1",
  together: "https://api.together.xyz/v1",
  huggingface: "https://router.huggingface.co/v1",
  ollama: "http://localhost:11434/v1",
};

const DEFAULT_AI_BASE_URL = AI_PROVIDER_PRESETS.openrouter;

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** Active provider preset; unknown values fall back to OpenRouter (never throws). */
export function resolveAiProvider(): AiProvider {
  const raw = (process.env.AI_PROVIDER || "openrouter").trim().toLowerCase();
  if (raw === "custom") return "custom";
  if (raw in AI_PROVIDER_PRESETS) return raw as AiProvider;
  logger.warn({ msg: "AI_PROVIDER unknown — using openrouter", provider: raw });
  return "openrouter";
}

/**
 * Base URL for the AI API. `AI_BASE_URL` wins when it is an absolute http(s)
 * URL; otherwise the provider preset (or the OpenRouter default) is used.
 */
export function resolveAiBaseUrl(): string {
  const explicit = process.env.AI_BASE_URL?.trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return trimUrl(explicit);
    } catch {
      /* fall through to the preset */
    }
    logger.warn({ msg: "AI_BASE_URL is not an absolute http(s) URL — using provider preset" });
  }
  const provider = resolveAiProvider();
  if (provider === "custom") {
    logger.warn({ msg: "AI_PROVIDER=custom without a valid AI_BASE_URL — using openrouter" });
    return DEFAULT_AI_BASE_URL;
  }
  return AI_PROVIDER_PRESETS[provider];
}

/** API key: `AI_API_KEY` first, then the historical OpenRouter variables. */
export function resolveAiApiKey(): string {
  return (
    process.env.AI_API_KEY ||
    process.env.OPENROUTERKEY ||
    process.env.OPENROUTER_API_KEY ||
    ""
  ).trim();
}

/** Everything a call site needs to reach the configured AI backend. */
export function resolveAiEndpoint(): { provider: AiProvider; baseUrl: string; apiKey: string } {
  return { provider: resolveAiProvider(), baseUrl: resolveAiBaseUrl(), apiKey: resolveAiApiKey() };
}

export interface ModelInfo {
  id: string;
  name: string;
  /** Short description of the model's strengths */
  description?: string;
  /** Estimated context window in tokens */
  contextLength?: number;
  /** Billing period: "weekly" = weekly free quota, "daily" = daily free quota, "auto" = OpenRouter auto-route */
  billingPeriod?: "weekly" | "daily" | "auto";
}

/**
 * TRUE built-in models — non-removable, always selectable.
 *
 * These are the platform's routing fallbacks (see `AI_FALLBACK_MODELS` in
 * `lib/services/ai/modelChain.ts` — the two lists MUST stay in sync; the
 * catalog test `aiModelCatalog.test.ts` guards equality). Every OTHER model
 * (catalog + admin-added custom) is editable/removable by an admin.
 */
export const BUILTIN_MODELS: ModelInfo[] = [
  {
    id: "openrouter/free",
    name: "OpenRouter Free (Auto-Router)",
    description: "Routes to random free model. Unreliable quotas.",
    contextLength: 200_000,
    billingPeriod: "auto",
  },
  {
    id: "openrouter/auto",
    name: "OpenRouter Auto (Auto-Router)",
    description: "Automatically routes to the best available model.",
    contextLength: 200_000,
    billingPeriod: "auto",
  },
  {
    id: "google/gemma-4-31b-it:free",
    name: "Gemma 4 31B (Daily Free)",
    description: "Free tool-capable model; default and last fallback when auto-routers fail.",
    contextLength: 262_144,
    billingPeriod: "daily",
  },
];

/** Builtin model IDs — non-removable in the admin model manager. */
export const BUILTIN_MODEL_IDS: ReadonlyArray<string> = BUILTIN_MODELS.map((m) => m.id);

/**
 * Available free models on OpenRouter (the editable catalog).
 *
 * Selection criteria:
 * - pricing.prompt = $0, pricing.completion = $0
 * - supports "tools" and "tool_choice" parameters
 * - no imminent expiration date
 * - diverse range of capabilities
 * - CONFIRMED present in the live OpenRouter `/models` catalog (re-verified 2026-11-30).
 *   Stale :free ids (nvidia nemotron/gpt-oss/ling/cohere) were removed — they
 *   now 404 or are excluded by the workspace ZDR guardrail. gemma-31b moved
 *   to BUILTIN_MODELS as the default.
 */
export const AVAILABLE_MODELS: ModelInfo[] = [
  // ── Daily Free Models (live catalog) ───────────────────────────────────
  {
    id: "google/gemma-4-26b-a4b-it:free",
    name: "Gemma 4 26B A4B (Daily)",
    description: "Google MoE open model, multimodal, 262K context",
    contextLength: 262_144,
    billingPeriod: "daily",
  },
];

// Backward-compatible alias for existing references
/** @deprecated Use the `id` field from `AVAILABLE_MODELS` instead */
export const FALLBACK_MODEL = DEFAULT_MODEL;

export interface AIConfig {
  model: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  enabled: boolean;
  /** OpenRouter session_id: sticky routing + Logs/Sessions grouping (≤256 chars). */
  sessionId?: string;
  /** OpenRouter reasoning controls (billed output tokens; opt-in). */
  reasoning?: {
    effort?: "max" | "xhigh" | "high" | "medium" | "low" | "minimal" | "none";
    max_tokens?: number;
    exclude?: boolean;
  };
  /** Opt-in server tools (beta); mapped to openrouter:* tool entries. */
  serverTools?: Array<"datetime" | "web_search" | "web_fetch">;
  /** Request a JSON object response (required for response-healing plugin). */
  jsonMode?: boolean;
  /** OpenRouter response-healing plugin — repairs malformed JSON (non-streaming). */
  responseHealing?: boolean;
}

/**
 * Get AI configuration from environment + admin overrides.
 * Priority: .env defaults > hardcoded defaults.
 * NOTE: This is synchronous/env-only — use `loadConfig()` for the full
 * DB-aware resolution (admin model/temperature/maxTokens/enabled overrides).
 */
export function getDefaultConfig(): AIConfig {
  return {
    model: process.env.AI_MODEL || DEFAULT_MODEL,
    apiKey: resolveAiApiKey(),
    temperature: 0.3,
    // 8192 output tokens: a 5-stock analysis batch + JSON reasoning easily
    // exceeds 2048 (observed truncated JSON → HOLD defaults).
    maxTokens: 8192,
    enabled: true,
    // Opt-in OpenRouter features (spec 45) — off unless env asks for them.
    reasoning: process.env.AI_REASONING_EFFORT
      ? ({ effort: process.env.AI_REASONING_EFFORT } as AIConfig["reasoning"])
      : undefined,
    serverTools: (process.env.AI_SERVER_TOOLS || "")
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is NonNullable<AIConfig["serverTools"]>[number] =>
        s === "datetime" || s === "web_search" || s === "web_fetch",
      ),
    jsonMode: process.env.AI_JSON_MODE === "1",
    responseHealing: process.env.AI_RESPONSE_HEALING === "1",
  };
}

/**
 * Load the effective AI config: DB `ai_config` Secret overrides merged onto
 * the env defaults. This is the single source of truth for pipelines that
 * must honor the admin model selection (e.g., daily recommendations).
 *
 * Priority: Admin DB config > .env defaults > hardcoded defaults.
 * Falls back to env config when the DB is unavailable or nothing is stored.
 */
export async function loadConfig(): Promise<AIConfig> {
  const envConfig = getDefaultConfig();
  try {
    // Lazy import keeps this module Prisma-free at top level (client-safe).
    const { db8 } = await import("@/lib/prisma");
    const stored = await db8.orm.public.Secret.where({ name: "ai_config" }).first();
    if (stored?.metadata && typeof stored.metadata === "object") {
      const db = stored.metadata as Record<string, unknown>;
      return {
        ...envConfig,
        model: (db.model as string) || envConfig.model,
        temperature: (db.temperature as number) ?? envConfig.temperature,
        maxTokens: (db.maxTokens as number) ?? envConfig.maxTokens,
        enabled: (db.enabled as boolean) ?? envConfig.enabled,
      };
    }
  } catch (err) {
    logger.warn({ msg: "loadConfig: DB unavailable, using env defaults", error: err instanceof Error ? err.message : String(err) });
  }
  return envConfig;
}

/**
 * Validate API key is configured.
 */
export function hasValidConfig(config?: AIConfig): boolean {
  const cfg = config || getDefaultConfig();
  return cfg.enabled && cfg.apiKey.length > 0 && cfg.model.length > 0;
}

/**
 * Validate that a model ID is in our allowed list (builtins + catalog).
 */
export function isValidModel(modelId: string): boolean {
  return BUILTIN_MODEL_IDS.includes(modelId) || AVAILABLE_MODELS.some((m) => m.id === modelId);
}
