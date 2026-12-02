// lib/services/ai/intelligence.ts — Orchestrator for AI Investment Intelligence
// Coordinates: cache check → parallel adapter fetch → build prompt → AI call → parse → cache store → audit

import logger from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { directPrompt, isQuotaExhausted } from "./llm-provider";
import { getDefaultConfig } from "./config";
import { modelFallbackChain } from "./modelChain";
import {
  buildStockAnalysisPrompt,
  parseStockAnalysisResponse,
  type StockAnalysisDocuments,
} from "./intelligence-prompt";
import { normalizeDocumentText } from "../document/normalize";
import {
  fetchQuoteData,
  fetchTechnicalsData,
  fetchValuationData,
  fetchFundamentalsData,
  fetchShareholdingData,
  fetchCorporateData,
  fetchNewsData,
  fetchPeersData,
} from "../intelligence/adapters";
import {
  getIntelligenceFromCache,
  setIntelligenceCache,
} from "../intelligence/cache";
import type {
  IntelligenceInput,
  IntelligenceReport,
  IntelligenceAnalysis,
} from "../intelligenceTypes";
import { QUOTA_EXHAUSTED_MESSAGE } from "./llm-provider";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface IntelligenceOptions {
  force?: boolean;
  userId?: number;
  /** Optional raw-text documents (annual report / concall transcript) supplied by the caller. */
  documents?: StockAnalysisDocuments;
}

export interface IntelligenceResult {
  report: IntelligenceReport | null;
  status: "cached" | "generated" | "quota_exhausted" | "failed";
  error?: string;
}

// ─── Main Orchestrator ───────────────────────────────────────────────────────

/**
 * Get investment intelligence for a symbol.
 * Cache-first, parallel adapter fetch, AI analysis, cache store.
 */
export async function getInvestmentIntelligence(
  symbol: string,
  options: IntelligenceOptions = {}
): Promise<IntelligenceResult> {
  const { force = false, userId, documents } = options;
  const upperSymbol = symbol.toUpperCase();

  // Normalize optional documents (empty strings treated as "not provided")
  const rawDocs = documents && (documents.annualReport || documents.concall)
    ? {
        annualReport: normalizeDocumentText(documents.annualReport),
        concall: normalizeDocumentText(documents.concall),
      }
    : undefined;
  const normalizedDocs: StockAnalysisDocuments | undefined =
    rawDocs && (rawDocs.annualReport || rawDocs.concall) ? rawDocs : undefined;

  // 1. Cache check (skip if force refresh)
  if (!force) {
    const cached = await getIntelligenceFromCache(upperSymbol);
    if (cached) {
      await auditLog("INTELLIGENCE_CACHE_HIT", upperSymbol, userId, { modelUsed: cached.modelUsed });
      return {
        report: {
          symbol: upperSymbol,
          analysis: cached.report.analysis,
          dataUsed: cached.report.dataUsed,
          modelUsed: cached.modelUsed,
          generatedAt: cached.generatedAt.toISOString(),
          version: cached.report.version,
          isCacheHit: true,
        },
        status: "cached",
      };
    }
  }

  // 2. Parallel adapter fetch (all return null on failure)
  const [quote, technicals, valuation, fundamentals, shareholding, corporate, news, peers] =
    await Promise.allSettled([
      fetchQuoteData(upperSymbol),
      fetchTechnicalsData(upperSymbol),
      fetchValuationData(upperSymbol),
      fetchFundamentalsData(upperSymbol),
      fetchShareholdingData(upperSymbol),
      fetchCorporateData(upperSymbol),
      fetchNewsData(upperSymbol),
      fetchPeersData(upperSymbol),
    ]);

  const input: IntelligenceInput = {
    quote: settleValue(quote),
    technicals: settleValue(technicals),
    valuation: settleValue(valuation),
    fundamentals: settleValue(fundamentals),
    shareholding: settleValue(shareholding),
    corporate: settleValue(corporate),
    news: settleValue(news),
    peers: settleValue(peers),
    symbol: upperSymbol,
  };

  // Check if all adapters failed
  const hasData = input.quote || input.technicals || input.valuation || input.fundamentals || input.corporate;
  if (!hasData) {
    await auditLog("INTELLIGENCE_FAILED", upperSymbol, userId, { error: "All adapters returned null" });
    return { report: null, status: "failed", error: "No data available for this symbol" };
  }

  // 3. Build prompt (full stock-analysis decision engine)
  const prompt = buildStockAnalysisPrompt(input, normalizedDocs);

  // 4. AI call with model fallback
  //
  // ROOT CAUSE FIX: `directPrompt` NEVER throws — on HTTP 429/404/etc it
  // returns a provider-error SENTINEL STRING ("AI request failed (HTTP 429)…",
  // "AI request failed (HTTP 404)…ZDR violation…", "AI is not configured…").
  // Previously any non-empty string was accepted as a "successful" response,
  // so a provider error was fed to `parseStockAnalysisResponse`, parsing
  // failed, and the simplified retry (which bypassed model selection) hit the
  // SAME saturated/unavailable model → HTTP 500. Now: provider-error strings
  // are NOT content; advance the fallback chain, break only once a response
  // actually PARSES into an analysis, and run the simplified retry on the
  // SAME model that answered (not the global default).
  const baseConfig = getDefaultConfig();
  const models = modelFallbackChain(baseConfig.model);

  let analysis: IntelligenceAnalysis | null = null;
  let modelUsed: string | null = null;
  let sawQuotaExhausted = false;

  for (const model of models) {
    const modelConfig = { ...baseConfig, model, sessionId: `intel:${upperSymbol}` };

    let raw: string;
    try {
      raw = await directPrompt(prompt, modelConfig);
    } catch (err) {
      logger.warn({ msg: "Intelligence AI call failed", model, error: err instanceof Error ? err.message : String(err) });
      continue;
    }

    // Account-wide quota (429 free-models-per-day / 402 credits): every model
    // fails the same way → skip, remember for honest final status.
    if (isQuotaExhausted(raw)) {
      sawQuotaExhausted = true;
      logger.warn({ msg: "Intelligence AI quota exhausted", model });
      continue;
    }

    // Provider-error sentinel (HTTP 429 upstream / 404 no-endpoint-ZDR /
    // misconfigured key): NOT analysis content → try next model.
    if (isProviderErrorResponse(raw)) {
      logger.warn({ msg: "Intelligence AI provider error, trying next model", model, preview: raw.slice(0, 200) });
      continue;
    }
    if (!raw || !raw.trim()) continue;

    // 5. Parse response
    analysis = parseStockAnalysisResponse(raw);

    // Retry once with simplified prompt ON THE SAME MODEL on parse failure
    if (!analysis) {
      logger.warn({ msg: "Intelligence parse failed, retrying with simplified prompt", symbol: upperSymbol, model });
      try {
        const simplifiedPrompt = `Analyze ${upperSymbol} and return ONLY a JSON object with fields: verdict (STRONG_BUY/BUY/ACCUMULATE/HOLD/REDUCE/SELL/STRONG_SELL/AVOID), conviction (0-10), confidence (0-100), summary (string). No markdown.`;
        const retryResponse = await directPrompt(simplifiedPrompt, modelConfig);
        if (
          retryResponse &&
          !isQuotaExhausted(retryResponse) &&
          !isProviderErrorResponse(retryResponse)
        ) {
          analysis = parseStockAnalysisResponse(retryResponse);
        }
      } catch {
        // ignore retry failure
      }
    }

    if (analysis) {
      modelUsed = model;
      break;
    }
    logger.warn({ msg: "Intelligence parse failed, trying next model", symbol: upperSymbol, model });
  }

  if (!analysis) {
    await auditLog("INTELLIGENCE_FAILED", upperSymbol, userId, {
      error: sawQuotaExhausted ? "AI quota exhausted on all models" : "All AI models failed",
    });
    if (sawQuotaExhausted) {
      return { report: null, status: "quota_exhausted", error: QUOTA_EXHAUSTED_MESSAGE };
    }
    return { report: null, status: "failed", error: "All AI models failed" };
  }

  // 6. Build report
  const report: IntelligenceReport = {
    symbol: upperSymbol,
    analysis,
    dataUsed: input,
    modelUsed,
    generatedAt: new Date().toISOString(),
    version: force ? Date.now() : 1,
    isCacheHit: false,
  };

  // 7. Cache store
  await setIntelligenceCache(upperSymbol, report, modelUsed);

  // 8. Audit
  await auditLog("INTELLIGENCE_GENERATED", upperSymbol, userId, {
    modelUsed,
    verdict: analysis.verdict,
    conviction: analysis.conviction ?? null,
    confidence: analysis.confidence,
    hasDocuments: Boolean(normalizedDocs),
    partialData: !input.quote || !input.technicals,
  });

  return { report, status: "generated" };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * `directPrompt` (lib/services/ai/llm-provider) never throws: on a non-OK
 * OpenRouter response or fetch failure it RETURNS a sentinel string. Those
 * strings are transport errors, not analysis content, and must never reach
 * `parseStockAnalysisResponse`. Kept in sync with llm-provider's messages.
 */
function isProviderErrorResponse(s: string | null | undefined): boolean {
  if (!s) return false;
  const t = s.trim();
  return t.startsWith("AI request failed") || t.startsWith("AI is not configured");
}

function settleValue<T>(result: PromiseSettledResult<T | null>): T | null {
  if (result.status === "fulfilled") return result.value;
  return null;
}

async function auditLog(
  action: "INTELLIGENCE_REQUESTED" | "INTELLIGENCE_GENERATED" | "INTELLIGENCE_CACHE_HIT" | "INTELLIGENCE_FAILED" | "INTELLIGENCE_UNAUTHORIZED",
  symbol: string,
  userId?: number,
  metadata?: Record<string, unknown>
): Promise<void> {
  try {
    await createAuditLog({
      action,
      userId,
      resource: "intelligence",
      resourceId: symbol,
      metadata: { symbol, ...metadata },
    });
  } catch {
    // Non-fatal
  }
}
