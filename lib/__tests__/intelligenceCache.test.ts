// lib/__tests__/intelligenceCache.test.ts — Tests for write-through intelligence cache
import {
  getIntelligenceFromCache,
  setIntelligenceCache,
  invalidateIntelligenceCache,
  resetIntelligenceCacheForTests,
} from "@/lib/services/intelligence/cache";
import { db8 } from "@/lib/prisma";
import type { IntelligenceReport } from "@/lib/services/intelligenceTypes";

// ─── Mock Prisma ─────────────────────────────────────────────────────────────

jest.mock("@/lib/prisma", () => {
  const first = jest.fn();
  const create = jest.fn();
  const update = jest.fn();
  const deleteRow = jest.fn();
  const aggregate = jest.fn();
  const all = jest.fn();
  const where: jest.Mock = jest.fn();
  where.mockReturnValue({ update, delete: deleteRow, aggregate, all });
  return {
    __esModule: true,
    db8: { orm: { public: { IntelligenceCache: { first, create, where, aggregate } } } },
    __mocks: { first, create, update, deleteRow, aggregate, all, where },
  };
});

const mocks = require("@/lib/prisma").__mocks as {
  first: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  deleteRow: jest.Mock;
  aggregate: jest.Mock;
  all: jest.Mock;
  where: jest.Mock;
};

// ─── Test Data ───────────────────────────────────────────────────────────────

const sampleReport: IntelligenceReport = {
  symbol: "RELIANCE",
  analysis: {
    verdict: "BUY",
    confidence: 75,
    fairValue: { low: 2700, mid: 2900, high: 3100 },
    technicalAnalysis: { trend: "Uptrend", support: 2750, resistance: 2900, indicators: "RSI 62" },
    fundamentalAnalysis: { strengths: [], weaknesses: [] },
    valuationAssessment: { assessment: "Fairly valued", relativeValue: "In line" },
    newsCatalysts: { positive: [], negative: [], neutral: [] },
    shareholdingTrend: { summary: "" },
    riskFactors: [],
    catalysts: [],
    scenarioAnalysis: { bull: "", base: "", bear: "" },
    summary: "Test summary",
  },
  dataUsed: {
    symbol: "RELIANCE",
    quote: null,
    technicals: null,
    valuation: null,
    fundamentals: null,
    shareholding: null,
    corporate: null,
    news: null,
    peers: null,
  },
  modelUsed: "google/gemma-4-31b-it:free",
  generatedAt: new Date().toISOString(),
  version: 1,
  isCacheHit: false,
};

// ─── Tests ───────────────────────────────────────────────────────────────────

beforeEach(() => {
  resetIntelligenceCacheForTests();
  jest.clearAllMocks();
});

describe("getIntelligenceFromCache", () => {
  it("returns null for missing symbol", async () => {
    mocks.first.mockResolvedValue(null);
    const result = await getIntelligenceFromCache("NONEXISTENT");
    expect(result).toBeNull();
  });

  it("returns null for expired entry", async () => {
    const expiredRow = {
      symbol: "TEST",
      data: sampleReport.analysis,
      modelUsed: "test-model",
      generatedAt: new Date(),
      expiresAt: new Date(Date.now() - 1000), // expired
    };
    mocks.first.mockResolvedValue(expiredRow as never);
    mocks.deleteRow.mockResolvedValue({} as never);

    const result = await getIntelligenceFromCache("TEST");
    expect(result).toBeNull();
    expect(mocks.where).toHaveBeenCalledWith({ symbol: "TEST" });
    expect(mocks.deleteRow).toHaveBeenCalledTimes(1);
  });

  it("returns valid entry from DB (memory miss → DB hit)", async () => {
    const futureDate = new Date(Date.now() + 86400000); // 1 day from now
    const dbRow = {
      symbol: "RELIANCE",
      data: sampleReport,
      modelUsed: "test-model",
      generatedAt: new Date(),
      expiresAt: futureDate,
    };
    mocks.first.mockResolvedValue(dbRow as never);

    const result = await getIntelligenceFromCache("RELIANCE");
    expect(result).not.toBeNull();
    expect(result!.report.symbol).toBe("RELIANCE");
    expect(result!.modelUsed).toBe("test-model");
  });

  it("returns cached entry from memory on second call", async () => {
    const futureDate = new Date(Date.now() + 86400000);
    const dbRow = {
      symbol: "TEST2",
      data: sampleReport,
      modelUsed: "test-model",
      generatedAt: new Date(),
      expiresAt: futureDate,
    };
    mocks.first.mockResolvedValue(dbRow as never);

    // First call — DB hit
    const result1 = await getIntelligenceFromCache("TEST2");
    expect(result1).not.toBeNull();
    expect(mocks.first).toHaveBeenCalledTimes(1);

    // Second call — memory hit (no DB call)
    const result2 = await getIntelligenceFromCache("TEST2");
    expect(result2).not.toBeNull();
    expect(mocks.first).toHaveBeenCalledTimes(1); // still 1
  });

  it("handles DB errors gracefully", async () => {
    mocks.first.mockRejectedValue(new Error("DB error"));
    const result = await getIntelligenceFromCache("ERROR");
    expect(result).toBeNull();
  });
});

describe("setIntelligenceCache", () => {
  it("writes to DB and memory", async () => {
    mocks.first.mockResolvedValue(null);
    mocks.create.mockResolvedValue({} as never);

    await setIntelligenceCache("RELIANCE", sampleReport, "test-model");
    await flush();

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "RELIANCE",
      })
    );

    // Verify memory cache was set (retrieve without DB call)
    mocks.first.mockResolvedValue(null);
    const memHit = await getIntelligenceFromCache("RELIANCE");
    expect(memHit).not.toBeNull(); // from memory
  });

  it("uppercases the symbol", async () => {
    mocks.first.mockResolvedValue(null);
    mocks.create.mockResolvedValue({} as never);

    await setIntelligenceCache("reliance", sampleReport, "test-model");
    await flush();

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "RELIANCE",
      })
    );
  });

  it("updates the row when it already exists", async () => {
    mocks.first.mockResolvedValue({ id: "row-1", symbol: "RELIANCE" } as never);
    mocks.update.mockResolvedValue({} as never);

    await setIntelligenceCache("RELIANCE", sampleReport, "test-model");
    await flush();

    expect(mocks.where).toHaveBeenCalledWith({ id: "row-1" });
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ modelUsed: "test-model" })
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("handles DB write failure (non-blocking)", async () => {
    mocks.first.mockRejectedValue(new Error("DB write failed"));

    // Should not throw
    await expect(
      setIntelligenceCache("FAIL", sampleReport, "test-model")
    ).resolves.toBeUndefined();
    await flush();
  });
});

describe("invalidateIntelligenceCache", () => {
  it("removes from both memory and DB", async () => {
    mocks.deleteRow.mockResolvedValue({} as never);

    // Set in memory first
    mocks.first.mockResolvedValue(null);
    mocks.create.mockResolvedValue({} as never);
    await setIntelligenceCache("INVALIDATE", sampleReport, "test");
    await flush();

    // Invalidate
    await invalidateIntelligenceCache("INVALIDATE");
    expect(mocks.where).toHaveBeenCalledWith({ symbol: "INVALIDATE" });
    expect(mocks.deleteRow).toHaveBeenCalledTimes(1);

    // Verify memory was cleared
    mocks.first.mockResolvedValue(null);
    const result = await getIntelligenceCache("INVALIDATE");
    expect(result).toBeNull();
  });

  it("handles missing symbol gracefully", async () => {
    mocks.deleteRow.mockRejectedValue(new Error("Record not found"));
    await expect(invalidateIntelligenceCache("MISSING")).resolves.toBeUndefined();
  });
});

/** Let the fire-and-forget DB write inside setIntelligenceCache settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Helper to access cache directly for verification
async function getIntelligenceCache(symbol: string) {
  return getIntelligenceFromCache(symbol);
}
