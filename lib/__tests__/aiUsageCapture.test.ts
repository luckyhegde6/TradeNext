/**
 * Spec 45 task 3: real OpenRouter usage must be captured per session and
 * merged into AI audit entries; session_id must reach the request body.
 */
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { noteAiUsage, takeAiUsage, resetAiUsageForTests } from "@/lib/services/ai/usageCapture";
import { trackAiCall } from "@/lib/services/ai/ai-monitoring";

jest.mock("@/lib/services/ai/ai-monitoring", () => {
  const actual = jest.requireActual("@/lib/services/ai/ai-monitoring");
  return { ...actual, persistAiCallToDb: jest.fn().mockResolvedValue(undefined) };
});

describe("OpenRouter usage capture", () => {
  beforeEach(() => resetAiUsageForTests());

  it("isolates usage by session and consumes it once", () => {
    noteAiUsage("intel:RELIANCE", { generationId: "gen-1", inputTokens: 100, outputTokens: 20 });
    noteAiUsage("intel:TCS", { generationId: "gen-2", inputTokens: 50, outputTokens: 10 });
    expect(takeAiUsage("intel:RELIANCE")?.generationId).toBe("gen-1");
    expect(takeAiUsage("intel:RELIANCE")).toBeUndefined();
    expect(takeAiUsage("intel:TCS")?.generationId).toBe("gen-2");
  });

  it("ignores empty session ids", () => {
    noteAiUsage(undefined, { generationId: "gen-x" });
    expect(takeAiUsage(undefined)).toBeUndefined();
  });

  it("merges captured usage into the persisted audit entry", async () => {
    noteAiUsage("rec:batch-1", {
      generationId: "gen-9",
      inputTokens: 400,
      outputTokens: 60,
      cachedTokens: 300,
      cost: 0.0012,
    });
    await trackAiCall({
      timestamp: new Date().toISOString(),
      action: "recommendation_batch",
      model: "openrouter/free",
      status: "success",
      tokensUsed: 999, // estimate from caller — must be replaced by real usage
      responseTimeMs: 120,
      sessionId: "rec:batch-1",
    });
    const { getAiCalls } = jest.requireActual("@/lib/services/ai/ai-monitoring") as {
      getAiCalls: (limit?: number) => Array<Record<string, unknown>>;
    };
    const entry = getAiCalls(1)[0];
    expect(entry.generationId).toBe("gen-9");
    expect(entry.tokensUsed).toBe(460);
    expect(entry.cachedTokens).toBe(300);
    expect(entry.cost).toBe(0.0012);
  });
});
