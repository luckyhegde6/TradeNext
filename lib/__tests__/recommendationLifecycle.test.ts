/**
 * Spec 53 — Recommendation lifecycle & swing surface.
 *
 * Covers the Performance service lifecycle:
 *   - includeToday default true vs explicit false (the next-day rule is
 *     intentionally changed by Spec 53; the old test is updated with a comment)
 *   - scope="swing" SwingSignal projection (read-only, honest mapping)
 *   - run-promotion split (absent closes, present stays, idempotent)
 *   - 90-day expiry sweep (boundary, bounded, only active rows)
 */

// ─── Mocks (MUST be before imports — SWC hoists jest.mock) ────────────────

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

jest.mock("@/lib/cache", () => ({
  __esModule: true,
  recommendationsCache: {
    get: jest.fn(() => null),
    set: jest.fn(),
    del: jest.fn(),
    flushAll: jest.fn(),
    keys: jest.fn(() => []),
  },
}));

jest.mock("@/lib/audit", () => ({
  __esModule: true,
  createAuditLog: jest.fn(async () => {}),
}));

jest.mock("@/lib/db-raw", () => ({
  dynamicRawQuery: jest.fn(async () => []),
}));

jest.mock("@/lib/sqlite", () => ({
  getSqliteFallback: jest.fn(() => null),
}));

jest.mock("@prisma/orm-postgres/orm-client", () => ({
  orderByField: jest.fn((_collection: unknown, field: string, direction: string) => ({ field, direction })),
}));

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const model = () => {
    const m: Record<string, jest.Mock> = {};
    for (const k of [
      "findFirst",
      "findUnique",
      "findMany",
      "count",
      "groupBy",
      "aggregate",
      "create",
      "createMany",
      "update",
      "updateMany",
      "upsert",
      "delete",
      "deleteMany",
    ]) {
      m[k] = jest.fn();
    }
    return m;
  };
  const mock = makePrisma8Mock({
    recommendationTracker: model(),
    swingSignal: model(),
    recommendationStatusHistory: model(),
  });
  return { __esModule: true, default: mock, db8: mock };
});

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  expireStaleTrackers,
  getPerformanceList,
  splitTrackersForPromotion,
  toSwingListItem,
  TRACKER_MAX_AGE_DAYS,
} from "@/lib/services/recommendationPerformanceService";

const db8Mock = require("@/lib/prisma").db8;
const tracker = db8Mock.recommendationTracker as Record<string, jest.Mock>;
const swingSignal = db8Mock.swingSignal as Record<string, jest.Mock>;

const { recommendationsCache } = require("@/lib/cache") as {
  recommendationsCache: { get: jest.Mock; set: jest.Mock; del: jest.Mock; flushAll: jest.Mock; keys: jest.Mock };
};

beforeEach(() => {
  jest.clearAllMocks();
  recommendationsCache.get.mockReturnValue(null);
  tracker.findMany.mockResolvedValue([]);
  tracker.count.mockResolvedValue(0);
  tracker.update.mockResolvedValue({});
  swingSignal.findMany.mockResolvedValue([]);
});

describe("Spec 53 · includeToday", () => {
  it("includes today by default (no createdAt exclusion)", async () => {
    await getPerformanceList({ limit: 10 });
    expect(tracker.findMany).toHaveBeenCalledTimes(1);
    expect(tracker.findMany.mock.calls[0][0].where).toBeUndefined();
  });

  it("keeps the next-day exclusion when includeToday=false", async () => {
    await getPerformanceList({ limit: 10, includeToday: false });
    expect(tracker.findMany.mock.calls[0][0].where).toEqual({
      createdAt: { lt: expect.any(Date) },
    });
  });
});

describe("Spec 53 · swing scope", () => {
  const signal = {
    id: "sig-1",
    symbol: "INFY",
    status: "active",
    price: 100,
    currentPrice: 110,
    targetPrice: 120,
    stopLoss: 95,
    postedAt: new Date("2026-12-01T00:00:00.000Z"),
    lastCheckedAt: new Date("2026-12-10T00:00:00.000Z"),
    analysis: { action: "LONG", reasoning: "momentum breakout", confidence: 72.5 },
    analysisMode: "AI Targets",
  };

  it("maps a SwingSignal row honestly (no writes, category swing)", () => {
    const item = toSwingListItem(signal);
    expect(item).toMatchObject({
      id: "sig-1",
      symbol: "INFY",
      category: "swing",
      entryPrice: 100,
      currentPrice: 110,
      targetPrice: 120,
      stopLoss: 95,
      aiRecommendation: "BUY",
      confidence: 72.5,
      reasoning: "momentum breakout",
      analysisMode: "AI Targets",
      createdAt: new Date("2026-12-01T00:00:00.000Z").toISOString(),
      lastCheckedAt: new Date("2026-12-10T00:00:00.000Z").toISOString(),
    });
    expect(item.returnPercent).toBe(10);
  });

  it("scope=swing reads SwingSignal and never the daily tracker table", async () => {
    swingSignal.findMany.mockResolvedValue([signal]);
    const res = await getPerformanceList({ scope: "swing", limit: 10 });
    expect(tracker.findMany).not.toHaveBeenCalled();
    expect(tracker.count).not.toHaveBeenCalled();
    expect(res.total).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.columns.length).toBeGreaterThan(0);
  });

  it("scope=swing with no signals returns items [] and total 0", async () => {
    const res = await getPerformanceList({ scope: "swing" });
    expect(res).toMatchObject({ items: [], total: 0 });
  });
});

describe("Spec 53 · run promotion split", () => {
  it("closes absent symbols and keeps today's picks", () => {
    const { toClose, kept } = splitTrackersForPromotion(
      [
        { id: "a", symbol: "AAA" },
        { id: "b", symbol: "BBB" },
      ],
      ["aaa"],
    );
    expect(toClose).toEqual(["b"]);
    expect(kept).toBe(1);
  });

  it("is idempotent: already-closed rows are not active input", () => {
    const active = [{ id: "b", symbol: "BBB" }];
    expect(splitTrackersForPromotion(active, ["AAA"]).toClose).toEqual(["b"]);
    // Second sweep sees the closed row gone from the active set.
    expect(splitTrackersForPromotion([], ["AAA"]).toClose).toEqual([]);
  });
});

describe("Spec 53 · 90-day expiry sweep", () => {
  it("expires active trackers at the 90-day boundary and only active rows", async () => {
    const now = new Date("2026-12-12T00:00:00.000Z");
    tracker.findMany.mockResolvedValue([
      { id: "old-1", status: "active", createdAt: new Date("2026-01-01T00:00:00.000Z") },
    ]);

    const expired = await expireStaleTrackers(now);

    expect(expired).toBe(1);
    const args = tracker.findMany.mock.calls[0][0];
    expect(args.where.status).toEqual({ in: ["active", "tracking"] });
    const cutoff = args.where.createdAt.lt as Date;
    expect(cutoff.toISOString()).toBe(
      new Date(now.getTime() - TRACKER_MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(tracker.update).toHaveBeenCalledWith({
      where: { id: "old-1" },
      data: { status: "expired", lastCheckedAt: now },
    });
    expect(recommendationsCache.flushAll).toHaveBeenCalled();
  });

  it("does nothing when no active tracker is stale (idempotent)", async () => {
    const expired = await expireStaleTrackers(new Date("2026-12-12T00:00:00.000Z"));
    expect(expired).toBe(0);
    expect(tracker.update).not.toHaveBeenCalled();
  });
});
