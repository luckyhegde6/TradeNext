/**
 * isQuotaExhausted must only short-circuit ACCOUNT-WIDE exhaustion.
 * A provider-specific 429 must still let modelFallbackChain() try other models.
 */
jest.mock("@openrouter/agent", () => ({ OpenRouter: jest.fn() }));

import { isQuotaExhausted } from "@/lib/services/ai/llm-provider";

describe("isQuotaExhausted", () => {
  it("does NOT treat a provider-specific 429 as account-wide exhaustion", () => {
    const raw =
      'AI request failed (HTTP 429). Please check your OpenRouter API key. ' +
      '[{"error":{"message":"Provider returned error","code":429,"metadata":' +
      '{"raw":"google/gemma-4-26b-a4b-it:free is temporarily rate-limited upstream. ' +
      'Please retry shortly, or add your own provider key to use your own limits",' +
      '"provider_name":"Google AI Studio"}}}]';
    expect(isQuotaExhausted(raw)).toBe(false);
  });

  it("treats the daily free-model 429 as exhaustion", () => {
    expect(
      isQuotaExhausted("AI request failed (HTTP 429). free-models-per-day"),
    ).toBe(true);
  });

  it("treats missing credits as exhaustion", () => {
    expect(
      isQuotaExhausted("AI request failed (HTTP 402). Insufficient credits"),
    ).toBe(true);
  });

  it("does not latch on a bare 'Rate limit' string", () => {
    expect(isQuotaExhausted("Rate limit")).toBe(false);
  });
});
