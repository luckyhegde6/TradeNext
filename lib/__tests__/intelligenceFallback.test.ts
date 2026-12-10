// lib/__tests__/intelligenceFallback.test.ts
// Regression tests for the "Analysis unavailable / Request failed (500)" RCA:
// directPrompt NEVER throws — on HTTP 429/404/etc it returns a provider-error
// sentinel STRING. The intelligence orchestrator must NOT treat those strings
// as analysis content; it must advance the model fallback chain, and the
// simplified retry must target the model that actually answered (not the
// global default). Mirrors the prod HDFCBANK incident logs.
import { getInvestmentIntelligence } from "@/lib/services/ai/intelligence";
import { resetIntelligenceCacheForTests } from "@/lib/services/intelligence/cache";
import { directPrompt } from "@/lib/services/ai/llm-provider";
import type { AIConfig } from "@/lib/services/ai/config";

// ─── Mocks ───────────────────────────────────────────────────────────────────

jest.mock("@/lib/services/ai/llm-provider", () => {
  const actual = jest.requireActual("@/lib/services/ai/llm-provider");
  return { ...actual, directPrompt: jest.fn() };
});

jest.mock("@/lib/services/intelligence/adapters", () => ({
  fetchQuoteData: jest.fn(),
  fetchTechnicalsData: jest.fn(),
  fetchValuationData: jest.fn(),
  fetchFundamentalsData: jest.fn(),
  fetchShareholdingData: jest.fn(),
  fetchCorporateData: jest.fn(),
  fetchNewsData: jest.fn(),
  fetchPeersData: jest.fn(),
}));

jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn().mockResolvedValue(null) }));

jest.mock("@/lib/services/ai/config", () => ({
  getDefaultConfig: jest.fn().mockReturnValue({
    model: "test-model",
    apiKey: "test-key",
    temperature: 0.3,
    maxTokens: 8192,
    enabled: true,
  }),
}));

jest.mock("@/lib/prisma", () => {
  const first = jest.fn().mockResolvedValue(null);
  const create = jest.fn().mockResolvedValue({});
  const update = jest.fn().mockResolvedValue({});
  const deleteRow = jest.fn().mockResolvedValue({});
  const aggregate = jest.fn().mockResolvedValue({ n: 0 });
  const all = jest.fn().mockResolvedValue([]);
  const where: jest.Mock = jest.fn();
  where.mockReturnValue({ update, delete: deleteRow, aggregate, all });
  return {
    __esModule: true,
    db8: { orm: { public: { IntelligenceCache: { first, create, where, aggregate } } } },
  };
});

const mockDirectPrompt = jest.mocked(directPrompt);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const validAiResponse = JSON.stringify({
  verdict: "BUY",
  confidence: 75,
  conviction: 7,
  fairValue: { low: 2700, mid: 2900, high: 3100 },
  summary: "Well-positioned.",
});

// Provider-error sentinels EXACTLY as lib/services/ai/llm-provider produces
// them on non-OK OpenRouter responses (copied from the prod incident logs).
const ERR_429_UPSTREAM =
  "AI request failed (HTTP 429). Please check your OpenRouter API key. " +
  '[{"error":{"message":"Provider returned error","code":429,"metadata":{"raw":"google/gemma-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits.","provider_name":"Google AI Studio","is_byok":false,"provider_error_code":"429","limit_source":"upstream_provider_shared_pool"}}}]';

const ERR_404_ZDR =
  "AI request failed (HTTP 404). Please check your OpenRouter API key. " +
  '[{"error":{"message":"0 endpoints out of 1 requested are available matching your guardrail restrictions and data policy. We removed them for the following reasons (an endpoint may have matched multiple reasons):\\nZDR violation (guardrail): 1 endpoint excluded; configurable at https://openrouter.ai/workspaces/default/guardrails","code":404,"metadata":{"input_endpoint_count":1,"ineligibility_reasons":[{"reason":"zdr-violation-by-guardrail","endpoint_count":1}],"failed_routing_step":"Filter by Guardrails"}}}]';

const ERR_429_DAILY_QUOTA =
  "AI request failed (HTTP 429). Please check your OpenRouter API key. " +
  '[{"error":{"message":"Rate limit exceeded: free-models-per-day","code":429}}]';

function modelOf(cfg: AIConfig | undefined): string {
  return cfg?.model ?? "";
}

// ─── Setup ───────────────────────────────────────────────────────────────────

beforeEach(async () => {
  resetIntelligenceCacheForTests();
  jest.clearAllMocks();
  const { fetchQuoteData } = jest.requireMock("@/lib/services/intelligence/adapters");
  fetchQuoteData.mockResolvedValue({
    symbol: "HDFCBANK", price: 1600, change: 5, percentChange: 0.3,
    pe: 18, pb: 2, marketCap: 1000000000000, fiftyTwoWeekHigh: 1800,
    fiftyTwoWeekLow: 1400, volume: 5000000, vwAP: null, sector: "Banking",
    industry: "Banking", faceValue: null, bookValue: null, eps: null, dividendYield: null,
  });
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("getInvestmentIntelligence model fallback on provider errors", () => {
  it("advances the fallback chain when a model returns a provider-error string (429 upstream / 404 ZDR)", async () => {
    // Prod incident shape: first model(s) return HTTP-429-as-string, a middle
    // route returns HTTP-404 ZDR-as-string, a later fallback answers normally.
    mockDirectPrompt.mockImplementation(async (_prompt, cfg) => {
      const model = modelOf(cfg as AIConfig);
      if (model === "openrouter/auto") return validAiResponse;
      if (model === "openrouter/free") return ERR_404_ZDR;
      return ERR_429_UPSTREAM;
    });

    const result = await getInvestmentIntelligence("HDFCBANK");

    expect(result.status).toBe("generated");
    expect(result.report?.modelUsed).toBe("openrouter/auto");
    expect(result.error).toBeUndefined();
  });

  it("tries the configured primary model first, not just the built-in fallbacks", async () => {
    mockDirectPrompt.mockImplementation(async (_prompt, cfg) => {
      const model = modelOf(cfg as AIConfig);
      return model === "test-model" ? validAiResponse : ERR_429_UPSTREAM;
    });

    const result = await getInvestmentIntelligence("HDFCBANK");

    expect(result.status).toBe("generated");
    expect(result.report?.modelUsed).toBe("test-model");
    expect(mockDirectPrompt).toHaveBeenCalledTimes(1);
  });

  it("does not treat provider-error strings as analysis; simplified retry targets the answering model", async () => {
    let testModelCalls = 0;
    mockDirectPrompt.mockImplementation(async (_prompt, cfg) => {
      const model = modelOf(cfg as AIConfig);
      if (model !== "test-model") return ERR_429_UPSTREAM;
      testModelCalls++;
      if (testModelCalls === 1) return "sorry, I cannot produce JSON for this"; // HTTP 200 but unparseable
      return JSON.stringify({ verdict: "BUY", conviction: 7, confidence: 80, summary: "ok" });
    });

    const result = await getInvestmentIntelligence("HDFCBANK");

    expect(result.status).toBe("generated");
    expect(testModelCalls).toBe(2); // full prompt + simplified retry, both on test-model
    const simplifiedCall = mockDirectPrompt.mock.calls.find((c) => String(c[0]).includes("ONLY a JSON"));
    expect(simplifiedCall).toBeDefined();
    expect(modelOf(simplifiedCall![1] as AIConfig)).toBe("test-model");
  });

  it("does not accept a provider-error simplified retry as analysis", async () => {
    // First response parses to nothing, simplified retry returns provider error,
    // no other model can help → honest failed (NOT a fabricated analysis, NOT quota).
    mockDirectPrompt.mockImplementation(async (_prompt, cfg) => {
      const model = modelOf(cfg as AIConfig);
      if (model !== "test-model") return ERR_429_UPSTREAM;
      return mockDirectPrompt.mock.calls.length % 2 === 1 ? "not json" : ERR_404_ZDR;
    });

    const result = await getInvestmentIntelligence("HDFCBANK");

    expect(result.status).not.toBe("generated");
    expect(result.report).toBeNull();
  });

  it("returns failed (not quota_exhausted) when every model returns a provider error that is not account-wide quota", async () => {
    mockDirectPrompt.mockResolvedValue(ERR_429_UPSTREAM);

    const result = await getInvestmentIntelligence("HDFCBANK");

    expect(result.status).toBe("failed");
    expect(result.report).toBeNull();
  });

  it("returns quota_exhausted when the failure is account-wide daily free quota", async () => {
    mockDirectPrompt.mockResolvedValue(ERR_429_DAILY_QUOTA);

    const result = await getInvestmentIntelligence("HDFCBANK");

    expect(result.status).toBe("quota_exhausted");
    expect(result.error).toContain("credits");
  });
});
