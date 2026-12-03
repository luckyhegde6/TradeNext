/** Spec 45 task 3: directPrompt sends session_id and captures real usage. */
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { directPrompt } from "@/lib/services/ai/llm-provider";
import { takeAiUsage, resetAiUsageForTests } from "@/lib/services/ai/usageCapture";

describe("directPrompt OpenRouter usage", () => {
  beforeEach(() => resetAiUsageForTests());

  it("sends session_id and records generation id + usage", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "gen-abc",
        choices: [{ message: { content: "OK" } }],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 8,
          prompt_tokens_details: { cached_tokens: 100 },
          cost: 0.0004,
          server_tool_use_details: { tool_calls_executed: 1 },
        },
      }),
    });
    const original = global.fetch;
    global.fetch = fetchMock as unknown as typeof global.fetch;
    try {
      const result = await directPrompt("test", {
        model: "openrouter/free",
        apiKey: "test-key",
        temperature: 0.3,
        maxTokens: 100,
        enabled: true,
        sessionId: "intel:HDFCBANK",
      });
      expect(result).toBe("OK");
      const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
      expect(body.session_id).toBe("intel:HDFCBANK");
      const usage = takeAiUsage("intel:HDFCBANK");
      expect(usage?.generationId).toBe("gen-abc");
      expect(usage?.cachedTokens).toBe(100);
      expect(usage?.serverToolUse).toEqual({ tool_calls_executed: 1 });
    } finally {
      global.fetch = original;
    }
  });

  it("omits session_id when config has none", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: "gen-x", choices: [{ message: { content: "OK" } }], usage: {} }),
    });
    const original = global.fetch;
    global.fetch = fetchMock as unknown as typeof global.fetch;
    try {
      await directPrompt("test", {
        model: "openrouter/free",
        apiKey: "test-key",
        temperature: 0.3,
        maxTokens: 100,
        enabled: true,
      });
      const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
      expect(body).not.toHaveProperty("session_id");
    } finally {
      global.fetch = original;
    }
  });
});
