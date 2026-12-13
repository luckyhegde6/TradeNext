/**
 * Daily Recommendation Agent — Analyzes stocks flagged by screeners
 * and generates BUY/HOLD/SELL recommendations with AI reasoning.
 *
 * Uses directPrompt() (no tool calling needed — stock data is pre-fetched).
 * Processes in batches of 20 for the free model to reduce API calls.
 */
import { directPrompt, getPromptTimeoutMs, isQuotaExhausted, QUOTA_EXHAUSTED_MESSAGE } from "./llm-provider";
import { markAiQuotaExhausted, isAiQuotaExhausted, isDailyFreeQuotaMessage, isAiCreditExhaustionMessage } from "./quotaLatch";
import { hasValidConfig, type AIConfig } from "./config";
import { modelFallbackChain } from "./modelChain";
import { trackAiCall } from "./ai-monitoring";
import { formatStockContext, type StockContext } from "./recommendation-context";
import { evaluateRecommendationLevels } from "@/lib/services/recommendationLevelEvaluator";
import {
  calculateFallbackRecommendation,
  ANALYSIS_MODE_AI,
  ANALYSIS_MODE_PREDICTION,
  type AnalysisMode,
} from "./fallbackAnalysis";
import logger from "@/lib/logger";

// ─── Types ───────────────────────────────────────────────────────────────

export interface AIRecommendation {
  recommendation: "BUY" | "HOLD" | "SELL";
  confidence: number; // 0–100
  targetPrice: number;
  stopLoss: number;
  timeHorizon: "short" | "medium" | "long";
  reasoning: string;
  riskFactors: string[];
}

export interface StockAnalysisInput {
  symbol: string;
  price: number;
  change: number;
  changePercent: number;
  volume: number;
  screenerNames: string[]; // which screeners flagged this stock
  marketCap?: number; // ₹ market cap (used for ranking, included in prompt)
  /** Momentum over ~20 sessions (used by fallback analysis). */
  momentum20?: number | null;
  /** Volatility over ~20 sessions (used by fallback analysis). */
  volatility20?: number | null;
  /** Fundamental context (corp actions, announcements, results) — optional, batched once per run. */
  context?: StockContext;
}

export interface StockAnalysisResult extends StockAnalysisInput {
  aiRecommendation: AIRecommendation;
  tokensUsed: number;
  executionMs: number;
  success: boolean;
  /** Spec 43: per-stock provenance ("AI Targets" | "Prediction Targets"). */
  analysisMode: AnalysisMode;
  error?: string;
}

// ─── Constants ───────────────────────────────────────────────────────────

const BATCH_SIZE = 20;
const RETRY_MAX = 2;
const RETRY_BASE_DELAY_MS = 1500;
const MAX_RETRY_DELAY_MS = 8000;

/** Number of batch workers running concurrently (OpenRouter free-tier friendly). */
const CONCURRENCY = 3;

function retryDelay(attempt: number): number {
  return Math.min(
    RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1),
    MAX_RETRY_DELAY_MS,
  );
}

/**
 * Hard per-batch wall-clock cap (5 minutes), covering ALL retry attempts for
 * one batch — never exceeded even if the per-request timeout is raised.
 * A dead/saturated model must fail fast, not hold the pipeline past the
 * Netlify 14-minute background-function safety net.
 */
const BATCH_TIMEOUT_MS = 5 * 60_000;

const SYSTEM_PROMPT = `You are a senior Indian stock market analyst for NSE-listed stocks. You analyze stocks based on price data, momentum, volume, and screener signals to produce actionable recommendations.

RULES:
1. For each stock, respond with a JSON object containing exactly these fields: recommendation, confidence, targetPrice, stopLoss, timeHorizon, reasoning, riskFactors.
2. recommendation must be either BUY or SELL — never HOLD; always choose a direction.
3. confidence is an integer 0–100 representing your conviction.
4. targetPrice and stopLoss are in INR (same scale as the input price). Set to 0 if not determinable.
5. timeHorizon is one of: short (< 1 month), medium (1–3 months), long (> 3 months).
6. reasoning is a concise 1–2 sentence explanation.
7. riskFactors is an array of 1–3 strings describing key risks.
8. Output MUST be a valid JSON array — one object per stock, in the same order as the input list.
9. Do NOT include markdown, commentary, or text outside the JSON array.`;

const RESPONSE_SCHEMA_HINT = `Return a JSON array like:
[
  {
    "symbol": "RELIANCE",
    "recommendation": "BUY",
    "confidence": 75,
    "targetPrice": 2950,
    "stopLoss": 2700,
    "timeHorizon": "medium",
    "reasoning": "Strong momentum with above-average volume and bullish screener signals.",
    "riskFactors": ["High P/E relative to sector", "Crude oil price sensitivity"]
  }
]`;

// ─── Public API ──────────────────────────────────────────────────────────

/**
 * Rank the COMBINED batch results (v3.52.0).
 *
 * The user-facing contract for a multi-batch run: "combine the result and then
 * order by score and confidence". Batches complete out of order (worker pool),
 * so the merge step is exactly where a deterministic order must be restored.
 *
 * Priority:
 *   1. successful before failed (a failed stock must never outrank a real verdict)
 *   2. confidence desc            — the AI's own conviction
 *   3. score desc                 — `screenerCount` (how many screeners agreed)
 *   4. marketCap desc             — liquidity tiebreak
 *   5. symbol asc                 — total ordering (stable across runs)
 *
 * Pure + non-mutating so it is trivially testable.
 */
export function rankStockAnalysisResults(
  results: StockAnalysisResult[],
): StockAnalysisResult[] {
  const score = (r: StockAnalysisResult) => r.screenerNames?.length ?? 0;
  return [...results].sort((a, b) => {
    if (a.success !== b.success) return a.success ? -1 : 1;
    if (b.aiRecommendation.confidence !== a.aiRecommendation.confidence) {
      return b.aiRecommendation.confidence - a.aiRecommendation.confidence;
    }
    if (score(b) !== score(a)) return score(b) - score(a);
    const capA = a.marketCap ?? 0;
    const capB = b.marketCap ?? 0;
    if (capB !== capA) return capB - capA;
    return a.symbol.localeCompare(b.symbol);
  });
}

/**
 * Analyze a list of stocks in batches of 20.
 * Partial failures are graceful — failed stocks get HOLD defaults.
 *
 * Batches run on a bounded-concurrency worker pool (CONCURRENCY=3): a
 * 100-stock run issues 5 calls instead of 20, keeping the whole AI phase
 * inside the 14-minute background-function safety net.
 *
 * Results are COMBINED and then ordered by score + confidence via
 * `rankStockAnalysisResults()` (v3.52.0) — batches finish out of order, so the
 * merge is the only place a deterministic ranking can be applied.
 */
export async function analyzeStocks(
  stocks: StockAnalysisInput[],
  config?: AIConfig
): Promise<StockAnalysisResult[]> {
  if (!hasValidConfig(config)) {
    logger.warn({ msg: "AI not configured, skipping recommendation analysis" });
    return stocks.map((s) => failedResult(s, "AI is not configured"));
  }

  // v3.51.0: the account-wide free daily quota is already spent for this UTC
  // day — every model in the chain would 429 the same way, so make ZERO HTTP
  // calls. Cleared automatically at the UTC reset (see quotaLatch.ts).
  if (isAiQuotaExhausted()) {
    logger.warn({
      msg: "AI daily free quota latched — skipping analysis without any API calls",
      stocks: stocks.length,
    });
    return stocks.map((s) =>
      failedResult(s, "AI daily free quota exhausted (resets at UTC midnight)"),
    );
  }

  const results: StockAnalysisResult[] = new Array(stocks.length);
  const totalBatches = Math.ceil(stocks.length / BATCH_SIZE);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    // Claims are synchronous (no await between read+increment), so each batch
    // is assigned to exactly one worker, in order.
    while (nextIndex < stocks.length) {
      const i = nextIndex;
      nextIndex += BATCH_SIZE;
      const batch = stocks.slice(i, i + BATCH_SIZE);
      const batchIndex = Math.floor(i / BATCH_SIZE);

      logger.info({
        msg: "Analyzing batch",
        batchIndex: batchIndex + 1,
        of: totalBatches,
        symbols: batch.map((s) => s.symbol),
      });

      try {
        const batchResults = await analyzeBatch(batch, config);
        batchResults.forEach((r, idx) => {
          results[i + idx] = r;
        });
      } catch (e) {
        logger.warn({
          msg: "Batch analysis failed",
          batchIndex: batchIndex + 1,
          error: e instanceof Error ? e.message : String(e),
        });
        batch.forEach((stock, idx) => {
          results[i + idx] = failedResult(stock, e instanceof Error ? e.message : String(e));
        });
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, totalBatches) }, () => worker()),
  );

  logger.info({
    msg: "Stock analysis complete",
    total: stocks.length,
    batches: totalBatches,
    succeeded: results.filter((r) => r && r.success).length,
    failed: results.filter((r) => !r || !r.success).length,
  });

  // Combine batches → one deterministic order (score + confidence).
  const ranked = rankStockAnalysisResults(results.filter(Boolean));

  logger.info({
    msg: "Stock analysis ranked",
    top: ranked.slice(0, 5).map((r) => ({
      symbol: r.symbol,
      recommendation: r.aiRecommendation.recommendation,
      confidence: r.aiRecommendation.confidence,
      score: r.screenerNames?.length ?? 0,
    })),
  });

  return ranked;
}

/**
 * Analyze a single stock (convenience wrapper).
 */
export async function analyzeSingleStock(
  stock: StockAnalysisInput,
  config?: AIConfig
): Promise<StockAnalysisResult> {
  const results = await analyzeStocks([stock], config);
  return results[0];
}

// ─── Internal ────────────────────────────────────────────────────────────

/**
 * Analyze a single batch of up to 20 stocks with retry + model fallback.
 *
 * VERIFICATION (v3.8.0): directPrompt never throws — it converts failures
 * into strings ("AI request failed…", "No response from AI.", empty content
 * on timeouts). Previously that meant an empty/timed-out/truncated answer was
 * accepted as a "successful" batch and silently produced all-HOLD defaults
 * with NO retry. Now the response must parse into a recommendation for EVERY
 * stock in the batch; anything else counts as an attempt failure and is
 * retried (up to RETRY_MAX).
 *
 * MODEL FALLBACK (v3.10.1): the primary model gets RETRY_MAX attempts; if it
 * is dead (404 / consistently unusable — the prod all-HOLD root cause), the
 * batch falls through to {@link AI_FALLBACK_MODELS} (one attempt each) so a
 * single broken model cannot kill the batch. The whole chain is bounded by
 * the hard per-batch deadline.
 */
async function analyzeBatch(
  stocks: StockAnalysisInput[],
  config?: AIConfig
): Promise<StockAnalysisResult[]> {
  const prompt = buildAnalysisPrompt(stocks);
  // Hard per-batch deadline: the whole retry loop (models + attempts +
  // backoffs) must finish within BATCH_TIMEOUT_MS. Each attempt's request
  // timeout is clamped to the remaining budget so a single call cannot
  // overrun the cap.
  const batchDeadline = Date.now() + BATCH_TIMEOUT_MS;
  const batchSessionId =
    `rec-${stocks.length}-${stocks[0]?.symbol ?? "batch"}-${batchDeadline}`.slice(0, 256);
  const chain = modelFallbackChain(config?.model);
  let lastError: string | undefined;
  let attemptsMade = 0;
  let usedModel: string | undefined;

  for (const model of chain) {
    // Primary uses the caller's config as-is; fallbacks swap the model only.
    // analyzeStocks guards hasValidConfig(config) before this runs, so config
    // is always populated here (the cast is for TS narrowing only).
    const modelConfig: AIConfig = {
      ...(config as AIConfig),
      model,
      sessionId: batchSessionId,
    };
    const attempts = model === config?.model ? RETRY_MAX : 1;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      attemptsMade++;
      const remaining = batchDeadline - Date.now();
      if (remaining <= 0) {
        lastError = `Batch exceeded ${BATCH_TIMEOUT_MS / 1000}s timeout`;
        logger.warn({ msg: "Batch timed out", model, attempt, error: lastError });
        break;
      }

      const attemptStart = Date.now();
      let response: string;
      try {
        response = await directPrompt(
          prompt,
          modelConfig,
          Math.min(remaining, getPromptTimeoutMs()),
        );
        usedModel = model;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        logger.warn({
          msg: "Batch attempt failed",
          model,
          attempt,
          of: attempts,
          error: lastError,
        });
        if (attempt < attempts) await sleep(retryDelay(attempt));
        continue;
      }
      const attemptMs = Date.now() - attemptStart;

      // Guard: mocks/network may yield non-string — treat as empty.
      const raw = typeof response === "string" ? response : "";

      // 429/402 early-exit: daily quota exhausted — retries and fallbacks will
      // also fail, so stop immediately to save requests.
      if (isQuotaExhausted(raw)) {
        lastError = QUOTA_EXHAUSTED_MESSAGE;
        // v3.51.0: latch the UTC day ONLY for the account-wide free DAILY budget
        // (`free-models-per-day`). A transient per-minute 429 must not disable
        // the AI for a whole day, so it is intentionally not latched.
        // v3.36 (Spec 36): the SAME latch now also covers account credit exhaustion
        // (HTTP 402 / "Insufficient credits" / "never purchased credits") — a
        // distinct AI-unavailable failure mode observed in prod (2026-11-02) that is
        // not the daily-quota 429 the daily predicate keys on.
        if (isDailyFreeQuotaMessage(raw) || isAiCreditExhaustionMessage(raw)) {
          markAiQuotaExhausted({ model, detail: raw.slice(0, 300) });
        }
        logger.warn({
          msg: "Rate limited — stopping batch (quota exhausted)",
          model,
          attempt,
          preview: raw.slice(0, 200),
        });
        // Track the 429 for monitoring visibility
        await trackAiCall({
          timestamp: new Date().toISOString(),
          action: "recommendation_batch",
          sessionId: batchSessionId,
          model,
          status: "error",
          tokensUsed: 0,
          responseTimeMs: attemptMs,
          analysisType: "recommendation",
          error: lastError,
          prompt: prompt.slice(0, 500),
        });
        // Throw to stop all remaining batches in analyzeStocks()
        throw new Error(lastError);
      }

      const recommendations = parseAIResponse(raw, stocks);
      if (!recommendations) {
        lastError = `Unusable AI response (${describeUnusable(raw)})`;
        logger.warn({
          msg: "Batch response unusable — retrying",
          model,
          attempt,
          of: attempts,
          error: lastError,
          preview: raw.slice(0, 200),
        });
        if (attempt < attempts) await sleep(retryDelay(attempt));
        continue;
      }

      const batchResults = stocks.map((stock, idx) => {
        const rec = recommendations[idx];
        if (!rec) {
          return failedResult(stock, "No recommendation returned for this stock");
        }
        // Daily Recommendations are actionable: never publish an AI HOLD.
        // Replace it with the same directional prediction target used when AI
        // is unavailable, and label the provenance accordingly.
        if (rec.recommendation === "HOLD") {
          logger.warn({
            msg: "AI returned HOLD — using directional prediction target",
            symbol: stock.symbol,
          });
          return {
            ...stock,
            aiRecommendation: calculateFallbackRecommendation(stock, "daily"),
            tokensUsed: estimateTokens(prompt) + estimateTokens(raw),
            executionMs: attemptMs,
            success: true,
            analysisMode: ANALYSIS_MODE_PREDICTION,
            error: "AI returned HOLD — prediction target applied",
          } satisfies StockAnalysisResult;
        }
        return {
          ...stock,
          aiRecommendation: rec,
          tokensUsed: estimateTokens(prompt) + estimateTokens(raw),
          executionMs: attemptMs,
          success: true,
          analysisMode: ANALYSIS_MODE_AI,
        } satisfies StockAnalysisResult;
      });

      // Track AI call for monitoring (await so it persists)
      await trackAiCall({
        timestamp: new Date().toISOString(),
        action: "recommendation_batch",
        sessionId: batchSessionId,
        model: usedModel || "unknown",
        status: "success",
        tokensUsed: batchResults.reduce((sum, r) => sum + r.tokensUsed, 0),
        responseTimeMs: attemptMs,
        analysisType: "recommendation",
        prompt: prompt.slice(0, 500),
        result: raw.slice(0, 1000),
      });

      return batchResults;
    }

    // Deadline hit — no point trying more models.
    if (Date.now() >= batchDeadline) break;
  }

  // All retries exhausted — track failure
  await trackAiCall({
    timestamp: new Date().toISOString(),
    action: "recommendation_batch",
    model: usedModel || config?.model || "unknown",
    status: "error",
    tokensUsed: 0,
    responseTimeMs: 0,
    analysisType: "recommendation",
    error: lastError || "unknown",
    prompt: prompt.slice(0, 500),
  });

  throw new Error(
    `Batch failed after ${attemptsMade} attempts (${chain.length} models): ${lastError || "unknown"}`,
  );
}

/**
 * Classify an unusable response for the retry log (never throws on input).
 */
function describeUnusable(response: string): string {
  const t = response.trim();
  if (!t) return "empty response";
  if (t.startsWith("AI request failed")) return "provider error";
  if (t.includes("No response from AI")) return "empty content";
  return "unparseable JSON";
}

/**
 * Build the analysis prompt for a batch of stocks.
 */
function buildAnalysisPrompt(stocks: StockAnalysisInput[]): string {
  const stockLines = stocks
    .map((s, i) => {
      const base = `${i + 1}. ${s.symbol} — Price: ₹${s.price}, Change: ${s.change >= 0 ? "+" : ""}${s.change} (${s.changePercent >= 0 ? "+" : ""}${s.changePercent}%), Volume: ${formatVolume(s.volume)}, Screeners: ${s.screenerNames.join(", ")}${s.marketCap ? `, Market Cap: ₹${formatMarketCap(s.marketCap)}` : ""}`;
      const context = s.context ? formatStockContext(s.symbol, s.context) : "";
      return context ? `${base}\n   Context:\n${indent(context, 3)}` : base;
    })
    .join("\n");

  return `${SYSTEM_PROMPT}

Analyze these NSE stocks and return a JSON array with one recommendation per stock. When fundamental context (corporate actions, announcements, quarterly results) is provided for a stock, weigh it alongside the technical price/momentum data and mention it in your reasoning when relevant.

${stockLines}

${RESPONSE_SCHEMA_HINT}

IMPORTANT: Return ONLY the JSON array. No markdown, no explanation.`;
}

/**
 * Parse the AI response into structured recommendations.
 *
 * Returns null when the response is NOT usable — unparseable, or the array
 * lacks a recommendation for one or more stocks (e.g. JSON truncated at the
 * maxTokens cap). The caller treats null as an attempt failure and retries,
 * instead of silently accepting all-HOLD defaults from a broken response.
 * Symbol matching is order-independent; index position is a lenient fallback.
 */
function parseAIResponse(response: string, stocks: StockAnalysisInput[]): AIRecommendation[] | null {
  // Try 1: Direct JSON parse
  let parsed = tryParseJSON(response);

  // Try 2: Extract from markdown code block (```json ... ```)
  if (!parsed) {
    parsed = extractFromCodeBlock(response);
  }

  // Try 3: Find the first [ ... ] array in the response
  if (!parsed) {
    parsed = extractJSONArray(response);
  }

  if (!Array.isArray(parsed)) {
    logger.warn({ msg: "Failed to parse AI response into array", preview: response.slice(0, 200) });
    return null;
  }

  // Map parsed objects to our schema, matching by symbol (order-independent).
  const recommendations: AIRecommendation[] = [];
  for (let idx = 0; idx < stocks.length; idx++) {
    const stock = stocks[idx];
    const raw = findRecommendationBySymbol(parsed, stock.symbol) || parsed[idx];

    if (!raw) {
      logger.warn({
        msg: "AI response missing recommendation for stock — treating as unusable",
        symbol: stock.symbol,
        responseCount: parsed.length,
      });
      return null;
    }

    recommendations.push(normalizeRecommendation(raw, stock));
  }

  return recommendations;
}

/**
 * Try to find a recommendation by symbol in the parsed array.
 */
function findRecommendationBySymbol(
  arr: Record<string, unknown>[],
  symbol: string
): Record<string, unknown> | undefined {
  return arr.find(
    (item) =>
      typeof item.symbol === "string" && item.symbol.toUpperCase() === symbol.toUpperCase()
  );
}

/**
 * Normalize a raw parsed object into a valid AIRecommendation.
 */
function normalizeRecommendation(raw: Record<string, unknown>, stock: StockAnalysisInput): AIRecommendation {
  const rec = toUpper(raw.recommendation);
  const validRec = rec === "BUY" || rec === "SELL" ? rec : "HOLD";

  const confidence = clamp(toNumber(raw.confidence), 0, 100);
  // Validate + correct target/SL direction-aware (BUY: target>price>stop;
  // SELL: target<price<stop; HOLD: tight band). Falls back to price-based
  // defaults when the model returns 0/contradictory/out-of-bounds levels —
  // prevents ₹0.00 targets AND inverted SELL levels from reaching trackers.
  const evaluation = evaluateRecommendationLevels({
    direction: validRec,
    price: stock.price,
    targetPrice: toNumber(raw.targetPrice),
    stopLoss: toNumber(raw.stopLoss),
    scope: "daily",
  });
  const targetPrice = evaluation.targetPrice;
  const stopLoss = evaluation.stopLoss;

  if (!evaluation.valid && evaluation.corrections.length > 0) {
    logger.warn({
      msg: "Recommendation levels corrected by evaluator",
      symbol: stock.symbol,
      direction: validRec,
      corrections: evaluation.corrections,
    });
  }

  const horizon = toUpper(raw.timeHorizon);
  const validHorizon: "short" | "medium" | "long" =
    horizon === "SHORT" || horizon === "LONG" ? (horizon.toLowerCase() as "short" | "long") : "medium";

  const reasoning =
    typeof raw.reasoning === "string" ? raw.reasoning.slice(0, 500) : "No reasoning provided";

  const riskFactors = Array.isArray(raw.riskFactors)
    ? raw.riskFactors.filter((r): r is string => typeof r === "string").slice(0, 5)
    : ["No risk factors provided"];

  return {
    recommendation: validRec,
    confidence,
    targetPrice,
    stopLoss,
    timeHorizon: validHorizon,
    reasoning,
    riskFactors,
  };
}

// ─── Parsing helpers ─────────────────────────────────────────────────────

function tryParseJSON(text: string): unknown | null {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

function extractFromCodeBlock(text: string): unknown | null {
  const match = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (match) {
    return tryParseJSON(match[1]);
  }
  return null;
}

function extractJSONArray(text: string): unknown | null {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return null;
  return tryParseJSON(text.slice(start, end + 1));
}

// ─── Utility helpers ─────────────────────────────────────────────────────

/** Indent every line of a multi-line string by `spaces` (for nested context blocks). */
function indent(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line.trim() ? `${pad}${line}` : line))
    .join("\n");
}

function toNumber(val: unknown): number {
  if (typeof val === "number") return val;
  if (typeof val === "string") {
    const n = parseFloat(val.replace(/[₹,%]/g, ""));
    return isNaN(n) ? 0 : n;
  }
  return 0;
}

function toUpper(val: unknown): string {
  return typeof val === "string" ? val.toUpperCase() : "";
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function formatVolume(vol: number): string {
  if (vol >= 1e7) return `${(vol / 1e7).toFixed(1)}Cr`;
  if (vol >= 1e5) return `${(vol / 1e5).toFixed(1)}L`;
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(1)}K`;
  return String(vol);
}

function formatMarketCap(mc: number): string {
  // TradingView returns market cap in ₹ (not in Cr/Lakh units)
  if (mc >= 1e12) return `${(mc / 1e12).toFixed(2)}L Cr`;
  if (mc >= 1e11) return `${(mc / 1e11).toFixed(2)}L Cr`;
  if (mc >= 1e9) return `${(mc / 1e7).toFixed(1)}Cr`;
  if (mc >= 1e7) return `${(mc / 1e7).toFixed(1)}Cr`;
  return String(mc);
}

function estimateTokens(text: string): number {
  // Rough estimate: ~4 chars per token
  return Math.ceil(text.length / 4);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function failedResult(stock: StockAnalysisInput, error: string): StockAnalysisResult {
  return {
    ...stock,
    // Prediction/fallback targets are real, actionable levels — mark success so
    // the daily pipeline persists them (targets survive, performance-checkable).
    // The error is retained for logging but the stock is not discarded.
    aiRecommendation: calculateFallbackRecommendation(stock, "daily"),
    tokensUsed: 0,
    executionMs: 0,
    success: true,
    analysisMode: ANALYSIS_MODE_PREDICTION,
    error,
  };
}
