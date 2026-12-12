// lib/__tests__/decision-engine-tuning-metrics.test.ts
// Spec 50 §12: aggregate metrics, exclusions, scopes, insufficient data.

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    recommendationTracker: { findMany: jest.fn() },
    swingSignal: { findMany: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import prisma from "@/lib/prisma";
import {
  computePerformanceMetrics,
  computeSensitivity,
} from "@/lib/services/decision-engine-tuning/metrics";

const tracker = (prisma as any).recommendationTracker.findMany as jest.Mock;
const swing = (prisma as any).swingSignal.findMany as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("computePerformanceMetrics", () => {
  it("daily: excludes active, skipped and rows missing price; hitRate/avg return over eligible", async () => {
    tracker.mockResolvedValue([
      { status: "target_achieved", entryPrice: 100, currentPrice: 110 },
      { status: "stop_loss_hit", entryPrice: 100, currentPrice: 95 },
      { status: "expired", entryPrice: 100, currentPrice: 102 },
      { status: "active", entryPrice: 100, currentPrice: 101 },
      { status: "skipped", entryPrice: 100, currentPrice: 101 },
      { status: "target_achieved", entryPrice: 100, currentPrice: null },
    ]);

    const m = await computePerformanceMetrics("daily");

    expect(m.status).toBe("ok");
    expect(m.sampleCount).toBe(3);
    expect(m.hitRate).toBeCloseTo(1 / 3);
    expect(m.averageReturnPct).toBeCloseTo((10 - 5 + 2) / 3);
  });

  it("swing: uses SwingSignal returnPercent and stays separate", async () => {
    swing.mockResolvedValue([
      { status: "target_achieved", returnPercent: 12 },
      { status: "stop_loss_hit", returnPercent: -4 },
      { status: "active", returnPercent: 3 },
    ]);

    const m = await computePerformanceMetrics("swing");

    expect(m.scope).toBe("swing");
    expect(m.sampleCount).toBe(2);
    expect(m.hitRate).toBe(0.5);
    expect(m.averageReturnPct).toBe(4);
    expect(tracker).not.toHaveBeenCalled();
  });

  it("requested paramSetId -> insufficient data (no attribution exists)", async () => {
    const m = await computePerformanceMetrics("daily", "ps-1");

    expect(m.status).toBe("insufficient-data");
    expect(m.paramSetId).toBe("ps-1");
    expect(m.hitRate).toBeUndefined();
    expect(m.averageReturnPct).toBeUndefined();
    expect(tracker).not.toHaveBeenCalled();
  });

  it("no eligible rows -> insufficient data with omitted metrics", async () => {
    tracker.mockResolvedValue([{ status: "active", entryPrice: 1, currentPrice: 2 }]);

    const m = await computePerformanceMetrics("daily");

    expect(m.status).toBe("insufficient-data");
    expect(m.hitRate).toBeUndefined();
  });

  it("DB failure -> insufficient data, never throws", async () => {
    tracker.mockRejectedValue(new Error("db down"));

    const m = await computePerformanceMetrics("daily");

    expect(m.status).toBe("insufficient-data");
  });
});

describe("computeSensitivity", () => {
  it("returns insufficient data with no synthetic series", async () => {
    const s = await computeSensitivity("FALLBACK_MIN_CONFIDENCE", "confidence");

    expect(s.status).toBe("insufficient-data");
    expect(s.points).toEqual([]);
  });
});
