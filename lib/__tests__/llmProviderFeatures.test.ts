/** Spec 45 task 4: OpenRouter features are opt-in and never sent by default. */
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { directPrompt } from "@/lib/services/ai/llm-provider";
import type { AIConfig } from "@/lib/services/ai/config";

const base: AIConfig = {
  model: "openrouter/free",
  apiKey: "test-key",
  temperature: 0.3,
  maxTokens: 8192,
  enabled: true,
};

async function bodyFor(config: AIConfig): Promise<Record<string, unknown>> {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ id: "gen-x", choices: [{ message: { content: "OK" } }], usage: {} }),
  });
  const original = global.fetch;
  global.fetch = fetchMock as unknown as typeof global.fetch;
  try {
    await directPrompt("Return JSON", config);
    return JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
  } finally {
    global.fetch = original;
  }
}

describe("directPrompt opt-in OpenRouter features", () => {
  it("sends no reasoning, tools, plugins or response_format by default", async () => {
    const body = await bodyFor(base);
    for (const key of ["reasoning", "tools", "plugins", "response_format"]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it("sends reasoning config only when requested", async () => {
    const body = await bodyFor({ ...base, reasoning: { effort: "low", exclude: true } });
    expect(body.reasoning).toEqual({ effort: "low", exclude: true });
  });

  it("sends json_object + response-healing only when requested", async () => {
    const body = await bodyFor({ ...base, jsonMode: true, responseHealing: true });
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.plugins).toEqual([{ id: "response-healing" }]);
  });

  it("maps enabled server tools to openrouter:* tool entries", async () => {
    const body = await bodyFor({
      ...base,
      serverTools: ["datetime", "web_search", "web_fetch"],
    });
    expect(body.tools).toEqual([
      { type: "openrouter:datetime" },
      { type: "openrouter:web_search" },
      { type: "openrouter:web_fetch" },
    ]);
  });
});
