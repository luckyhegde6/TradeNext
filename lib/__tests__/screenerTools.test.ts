/**
 * Screener-agent tool contract tests (spec 45 task 2):
 * the system prompt must not advertise a tool the agent does not define, and
 * the quote tool must call the real Next.js route.
 */
jest.mock("@openrouter/agent", () => ({
  __esModule: true,
  tool: (def: Record<string, unknown>) => {
    const store = ((globalThis as Record<string, unknown>).__screenerTools ??= {}) as Record<string, unknown>;
    store[def.name as string] = def;
    return def;
  },
  stepCountIs: () => ({ maxSteps: 5 }),
}));

jest.mock("@/lib/services/ai/llm-provider", () => ({
  getClient: jest.fn(() => ({ callModel: jest.fn() })),
}));

describe("screener agent tools", () => {
  let tools: Record<string, { name: string; execute: (args: Record<string, unknown>) => Promise<string> }>;
  let systemPrompt: string;

  beforeAll(() => {
    process.env.INTERNAL_API_BASE_URL = "https://example.test";
    jest.resetModules();
    systemPrompt = (require("@/lib/services/ai/prompts") as { SCREENER_SYSTEM_PROMPT: string }).SCREENER_SYSTEM_PROMPT;
    require("@/lib/services/ai/screener-agent");
    tools = ((globalThis as Record<string, unknown>).__screenerTools ?? {}) as typeof tools;
  });

  it("does not advertise the nonexistent search_stocks tool", () => {
    expect(systemPrompt).not.toContain("search_stocks");
    for (const advertised of ["get_stock_quote", "get_top_gainers", "get_top_losers", "get_market_indices"]) {
      expect(systemPrompt).toContain(advertised);
    }
  });

  it("defines exactly the four advertised tools", () => {
    expect(Object.keys(tools).sort()).toEqual([
      "get_market_indices",
      "get_stock_quote",
      "get_top_gainers",
      "get_top_losers",
    ]);
  });

  it("fetches the quote from the real /api/nse/stock/[symbol]/quote route", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ symbol: "RELIANCE", price: 2500 }),
    });
    const original = global.fetch;
    global.fetch = fetchMock as unknown as typeof global.fetch;
    try {
      await tools.get_stock_quote.execute({ symbol: "RELIANCE" });
      expect(fetchMock).toHaveBeenCalledWith("https://example.test/api/nse/stock/RELIANCE/quote");
    } finally {
      global.fetch = original;
    }
  });
});
