/**
 * OpenRouter LLM Provider using @openrouter/agent SDK.
 *
 * Two modes:
 * 1. `callModel()` — Multi-turn agent with tools, auto-execution, stop conditions
 * 2. `directPrompt()` — Simple Q&A (no tools, single turn)
 *
 * Both use the agent SDK's OpenRouter client under the hood.
 */
import { OpenRouter } from "@openrouter/agent";
import { getDefaultConfig, resolveAiEndpoint, type AIConfig } from "./config";
import { noteAiUsage, type AiUsageInfo } from "./usageCapture";
import logger from "@/lib/logger";

/**
 * Hard per-request timeout for directPrompt. The free-tier models
 * (e.g. google/gemma-4-31b-it:free) routinely take 30-90s per
 * batch under load — a 30s cap caused every attempt to abort mid-generation
 * ("AI request failed. Please try again later."), which the batch layer then
 * mistook for a successful-but-unparseable answer. Default 120s, overridable
 * via AI_PROMPT_TIMEOUT_MS.
 */
const DEFAULT_PROMPT_TIMEOUT_MS = 120_000;

export function getPromptTimeoutMs(): number {
  const v = Number(process.env.AI_PROMPT_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_PROMPT_TIMEOUT_MS;
}

let cachedClient: OpenRouter | null = null;
let cachedConfigHash = "";

function configHash(cfg: AIConfig): string {
  return `${cfg.model}|${cfg.temperature}|${cfg.maxTokens}|${cfg.apiKey.slice(0, 8)}`;
}

/**
 * Get or create a cached OpenRouter Agent SDK client.
 * Re-creates if config changes.
 */
export function getClient(config?: AIConfig): OpenRouter {
  const cfg = config || getDefaultConfig();
  const hash = configHash(cfg);

  if (cachedClient && cachedConfigHash === hash) {
    return cachedClient;
  }

  if (!cfg.apiKey) {
    logger.warn({ msg: "No OpenRouter API key configured. AI features will be disabled." });
  }

  cachedClient = new OpenRouter({
    apiKey: cfg.apiKey,
  });

  cachedConfigHash = hash;
  return cachedClient;
}

/**
 * Reset the cached client instance (e.g., when config changes).
 */
export function resetClient(): void {
  cachedClient = null;
  cachedConfigHash = "";
}

/**
 * Alias for backward compatibility.
 * @deprecated Use getClient() instead.
 */
export const getLLM = getClient;
/** @deprecated Use resetClient() instead. */
export const resetLLM = resetClient;

/**
 * Simple direct fetch to OpenRouter (bypasses Agent SDK for quick calls).
 * Useful for simple completions without tool calling or agent setup.
 *
 * @param timeoutMs Optional per-call timeout override (defaults to
 *   getPromptTimeoutMs()). Callers with a hard batch deadline (e.g. the
 *   recommendation agent's 5-minute cap) pass the remaining budget so a
 *   single attempt can never overrun it.
 */
/**
 * User-facing message when OpenRouter daily quota is exhausted.
 * Displayed in UI, Telegram, and IPO analysis error responses.
 */
export const QUOTA_EXHAUSTED_MESSAGE =
  "AI credits exhausted — try after 6 hours or wait for the daily reset.";

/**
 * Detect ACCOUNT-WIDE AI exhaustion: the daily free-model quota (429 with
 * `free-models-per-day`) or missing credits (402). These affect every model in
 * the fallback chain, so agents bail early.
 *
 * A provider-specific 429 ("temporarily rate-limited upstream") is NOT
 * account-wide — it only affects the current model. Treating it as exhaustion
 * skips `modelFallbackChain()` and surfaces the raw error even when a fallback
 * model would work. Such 429s must return false so the chain continues.
 */
export function isQuotaExhausted(response: string): boolean {
  const s = response.toLowerCase();
  return (
    response.includes("HTTP 402") ||
    s.includes("insufficient credits") ||
    s.includes("never purchased credits") ||
    s.includes("free-models-per-day") ||
    s.includes("free models per day") ||
    (s.includes("free-model") && s.includes("day"))
  );
}

export async function directPrompt(
  prompt: string,
  config?: AIConfig,
  timeoutMs?: number
): Promise<string> {
  const cfg = config || getDefaultConfig();
  const endpoint = resolveAiEndpoint();
  const apiKey = cfg.apiKey || endpoint.apiKey;
  const isOpenRouter = endpoint.provider === "openrouter";

  if (!apiKey) {
    return "AI is not configured. Please set AI_API_KEY (or OPENROUTERKEY) in your environment.";
  }

  try {
    const response = await fetch(`${endpoint.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        // OpenRouter-specific attribution headers.
        ...(isOpenRouter
          ? {
              "HTTP-Referer": process.env.NEXT_PUBLIC_BASE_URL || "https://tradenext6.app",
              "X-Title": "TradeNext AI",
            }
          : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: "user", content: prompt }],
        temperature: cfg.temperature,
        max_tokens: cfg.maxTokens,
        // OpenRouter extensions only — other OpenAI-compatible endpoints may
        // reject unknown fields.
        ...(isOpenRouter && cfg.sessionId ? { session_id: cfg.sessionId.slice(0, 256) } : {}),
        ...(isOpenRouter && cfg.reasoning ? { reasoning: cfg.reasoning } : {}),
        ...(isOpenRouter && cfg.serverTools?.length
          ? { tools: cfg.serverTools.map((tool) => ({ type: `openrouter:${tool}` })) }
          : {}),
        ...(cfg.jsonMode ? { response_format: { type: "json_object" } } : {}),
        ...(isOpenRouter && cfg.responseHealing ? { plugins: [{ id: "response-healing" }] } : {}),
      }),
      signal: AbortSignal.timeout(
        Math.max(1_000, timeoutMs ?? getPromptTimeoutMs()),
      ),
    });

    if (!response.ok) {
      const errText = await response.text();
      logger.error({ msg: "OpenRouter API error", status: response.status, error: errText });
      // v3.51.0: keep the plain "HTTP <status>" marker (isQuotaExhausted keys
      // off it) AND surface a trimmed copy of the provider body so the daily
      // free-quota latch can detect `free-models-per-day`. The body is
      // provider JSON — attached only as a bracketed detail, never as control
      // flow, so existing substring checks keep working unchanged.
      const detail = errText.replace(/\s+/g, " ").trim().slice(0, 300);
      return `AI request failed (HTTP ${response.status}). Please check your OpenRouter API key.${detail ? ` [${detail}]` : ""}`;
    }

    const data = await response.json();
    // Real usage (not estimates) is the only auditable cost signal. Keep the
    // string return contract — the data travels via structured logs + the
    // session-keyed usage store consumed by trackAiCall.
    const usage = (data.usage ?? {}) as Record<string, unknown>;
    const details = (usage.prompt_tokens_details ?? {}) as Record<string, unknown>;
    const aiUsage: AiUsageInfo = {
      generationId: typeof data.id === "string" ? data.id : undefined,
      inputTokens: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || undefined,
      outputTokens: Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || undefined,
      cachedTokens: Number(details.cached_tokens ?? 0) || undefined,
      cost: Number(usage.cost ?? 0) || undefined,
      serverToolUse:
        usage.server_tool_use_details && typeof usage.server_tool_use_details === "object"
          ? (usage.server_tool_use_details as Record<string, number>)
          : undefined,
    };
    logger.info({
      msg: "OpenRouter usage",
      model: cfg.model,
      sessionId: cfg.sessionId,
      generationId: aiUsage.generationId,
      inputTokens: aiUsage.inputTokens,
      outputTokens: aiUsage.outputTokens,
      cachedTokens: aiUsage.cachedTokens,
      cost: aiUsage.cost,
      serverToolUse: aiUsage.serverToolUse,
    });
    noteAiUsage(cfg.sessionId, aiUsage);
    return data.choices?.[0]?.message?.content || "No response from AI.";
  } catch (err) {
    logger.error({ msg: "OpenRouter fetch failed", error: err });
    return "AI request failed. Please try again later.";
  }
}
