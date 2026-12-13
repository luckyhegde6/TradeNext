// lib/__tests__/decision-engine-tuning-analytics.test.ts
// Spec 54 T4: cards reconcile with the admin stats, IST-day series, labeled
// swing cohort, bounded drilldown with pagination.

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    recommendationTracker: { count: jest.fn(), groupBy: jest.fn(), findMany: jest.fn() },
    dailyRecommendationRun: { count: jest.fn(), findMany: jest.fn() },
    recommendationStatusHistory: { findMany: jest.fn() },
    swingAnalysisJob: { count: jest.fn() },
    swingSignal: { count: jest.fn(), groupBy: jest.fn(), findMany: jest.fn() },
    secret: { findFirst: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import prisma from "@/lib/prisma";
import {
  getDrilldown,
  getScopeCards,
  getSeries,
} from "@/lib/services/decision-engine-tuning/metrics";

const db = prisma as any;

beforeEach(() => {
  jest.clearAllMocks();
  db.secret.findFirst.mockResolvedValue(null);
  db.recommendationTracker.count.mockResolvedValue(0);
  db.recommendationTracker.groupBy.mockResolvedValue([]);
  db.recommendationTracker.findMany.mockResolvedValue([]);
  db.dailyRecommendationRun.count.mockResolvedValue(0);
  db.dailyRecommendationRun.findMany.mockResolvedValue([]);
  db.recommendationStatusHistory.findMany.mockResolvedValue([]);
  db.swingAnalysisJob.count.mockResolvedValue(0);
  db.swingSignal.count.mockResolvedValue(0);
  db.swingSignal.groupBy.mockResolvedValue([]);
  db.swingSignal.findMany.mockResolvedValue([]);
});

describe("getScopeCards", () => {
  it("daily cards reconcile with /api/admin/recommendations", async () => {
    db.dailyRecommendationRun.count.mockResolvedValue(100);
    db.recommendationTracker.count.mockResolvedValue(1696);
    db.recommendationTracker.groupBy.mockResolvedValue([
      { status: "active", _count: 1696 },
      { status: "target_achieved", _count: 143 },
      { status: "stop_loss_hit", _count: 216 },
    ]);

    expect(await getScopeCards("daily")).toEqual([
      { key: "totalRuns", label: "Total Runs", value: 100 },
      { key: "activeTrackers", label: "Active Trackers", value: 1696 },
      { key: "targetAchieved", label: "Target Achieved", value: 143 },
      { key: "stopLossHit", label: "Stop Loss Hit", value: 216 },
    ]);
    // Same status filter as the admin route ("tracking" is legacy).
    expect(db.recommendationTracker.count.mock.calls[0][0].where).toEqual({
      status: { in: ["active", "tracking"] },
    });
  });

  it("swing cards read SwingAnalysisJob/SwingSignal", async () => {
    db.swingAnalysisJob.count.mockResolvedValue(42);
    db.swingSignal.groupBy.mockResolvedValue([
      { status: "active", _count: 100 },
      { status: "target_achieved", _count: 20 },
      { status: "stop_loss_hit", _count: 30 },
      { status: "expired", _count: 5 },
    ]);

    expect(await getScopeCards("swing")).toEqual([
      { key: "totalJobs", label: "Total Jobs", value: 42 },
      { key: "activeSignals", label: "Active Signals", value: 100 },
      { key: "targetAchieved", label: "Target Achieved", value: 20 },
      { key: "stopLossHit", label: "Stop Loss Hit", value: 30 },
      { key: "expired", label: "Expired", value: 5 },
    ]);
  });
});

describe("getSeries", () => {
  const now = new Date("2026-12-13T06:00:00.000Z"); // 11:30 IST

  it("buckets daily transitions by IST day and stays bounded", async () => {
    db.dailyRecommendationRun.findMany.mockResolvedValue([
      { runDate: new Date("2026-12-12T20:00:00.000Z") }, // IST 2026-12-13 01:30
      { runDate: new Date("2026-12-12T10:00:00.000Z") }, // IST 2026-12-12 15:30
    ]);
    db.recommendationStatusHistory.findMany.mockResolvedValue([
      { createdAt: new Date("2026-12-12T19:00:00.000Z"), newStatus: "target_achieved" }, // IST 12-13
      { createdAt: new Date("2026-12-11T19:00:00.000Z"), newStatus: "stop_loss_hit" }, // IST 12-12
      { createdAt: new Date("2026-12-10T05:00:00.000Z"), newStatus: "target_achieved" }, // IST 12-10 (outside 3d)
    ]);

    const res = await getSeries("daily", 3, now);

    expect(res.seriesKind).toBe("daily-transitions");
    expect(res.series.map((p) => p.date)).toEqual(["2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(res.series.find((p) => p.date === "2026-12-13")).toMatchObject({
      runs: 1,
      targetHit: 1,
      hitRate: 1,
    });
    expect(res.series.find((p) => p.date === "2026-12-12")).toMatchObject({
      runs: 1,
      stopHit: 1,
      hitRate: 0,
    });
    expect(db.dailyRecommendationRun.findMany.mock.calls[0][0].take).toBe(20_000);
    expect(db.recommendationStatusHistory.findMany.mock.calls[0][0].take).toBe(20_000);
    expect(db.recommendationStatusHistory.findMany.mock.calls[0][0].where.createdAt.gte).toBeInstanceOf(Date);
  });

  it("labels the swing series as a posted-day cohort", async () => {
    db.swingSignal.findMany.mockResolvedValue([
      { postedAt: new Date("2026-12-12T10:00:00.000Z"), status: "target_achieved" },
      { postedAt: new Date("2026-12-12T11:00:00.000Z"), status: "active" },
      { postedAt: new Date("2026-12-13T11:00:00.000Z"), status: "stop_loss_hit" },
    ]);

    const res = await getSeries("swing", 3, now);

    expect(res.seriesKind).toBe("swing-cohort");
    expect(res.attribution).toBe("aggregate");
    expect(res.series.find((p) => p.date === "2026-12-12")).toMatchObject({
      targetHit: 1,
      active: 1,
      hitRate: 1,
    });
    expect(res.series.find((p) => p.date === "2026-12-13")).toMatchObject({ stopHit: 1 });
    expect(db.swingSignal.findMany.mock.calls[0][0].take).toBe(20_000);
  });

  it("labels approximate attribution when a tuning window is active", async () => {
    db.secret.findFirst.mockResolvedValue({
      metadata: {
        currentParamSetId: "ps-1",
        paramSets: {},
        version: 2,
        values: {},
        baselineId: null,
        reason: "x",
        createdBy: 1,
        createdAt: "2026-12-10T00:00:00.000Z",
        status: "active",
      },
    });

    const res = await getSeries("daily", 3, now);

    expect(res.attribution).toBe("window-approximate");
    expect(res.window).toEqual({ paramSetId: "ps-1", from: "2026-12-10T00:00:00.000Z", to: null });
  });
});

describe("getDrilldown", () => {
  it("daily filters by status/date and paginates", async () => {
    db.recommendationTracker.count.mockResolvedValue(120);
    db.recommendationTracker.findMany.mockResolvedValue([
      {
        id: "t1",
        symbol: "TCS",
        status: "target_achieved",
        entryPrice: 100,
        currentPrice: 110,
        targetPrice: 110,
        stopLoss: 95,
        confidence: 80,
        analysisMode: "AI Targets",
        lastCheckedAt: null,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      },
    ]);

    const res = await getDrilldown({
      scope: "daily",
      status: "target_achieved",
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-13T00:00:00.000Z"),
      limit: 50,
      offset: 50,
    });

    expect(res.total).toBe(120);
    expect(res.hasMore).toBe(true);
    expect(res.rows[0]).toMatchObject({
      id: "t1",
      symbol: "TCS",
      entryPrice: 100,
      currentPrice: 110,
      returnPercent: 10,
      lastCheckedAt: null,
      createdAt: "2026-12-12T00:00:00.000Z",
    });
    const args = db.recommendationTracker.findMany.mock.calls[0][0];
    expect(args.take).toBe(50);
    expect(args.skip).toBe(50);
    expect(args.where).toMatchObject({
      status: "target_achieved",
      createdAt: { gte: new Date("2026-12-01T00:00:00.000Z"), lte: new Date("2026-12-13T00:00:00.000Z") },
    });
  });

  it("swing maps the signal price to entry and reuses returnPercent", async () => {
    db.swingSignal.count.mockResolvedValue(1);
    db.swingSignal.findMany.mockResolvedValue([
      {
        id: "s1",
        symbol: "INFY",
        status: "stop_loss_hit",
        price: 200,
        currentPrice: 190,
        targetPrice: 220,
        stopLoss: 190,
        returnPercent: -5,
        confidence: 70,
        analysisMode: "Prediction Targets",
        lastCheckedAt: new Date("2026-12-12T06:00:00.000Z"),
        createdAt: new Date("2026-12-11T00:00:00.000Z"),
      },
    ]);

    const res = await getDrilldown({ scope: "swing", limit: 10, offset: 0 });

    expect(res.rows[0]).toMatchObject({ entryPrice: 200, returnPercent: -5 });
    expect(res.hasMore).toBe(false);
  });

  it("caps the page size", async () => {
    await getDrilldown({ scope: "daily", limit: 5000, offset: 0 });

    expect(db.recommendationTracker.findMany.mock.calls[0][0].take).toBe(200);
  });

  it("status=active groups legacy tracking rows (daily)", async () => {
    await getDrilldown({ scope: "daily", status: "active", limit: 10, offset: 0 });

    expect(db.recommendationTracker.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ["active", "tracking"] },
    });
    expect(db.recommendationTracker.count.mock.calls[0][0].where).toEqual({
      status: { in: ["active", "tracking"] },
    });
  });

  it("status=active groups legacy tracking rows (swing)", async () => {
    await getDrilldown({ scope: "swing", status: "active", limit: 10, offset: 0 });

    expect(db.swingSignal.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ["active", "tracking"] },
    });
  });

  it("keeps other statuses exact", async () => {
    await getDrilldown({ scope: "daily", status: "target_achieved", limit: 10, offset: 0 });
    expect(db.recommendationTracker.findMany.mock.calls[0][0].where).toEqual({
      status: "target_achieved",
    });

    await getDrilldown({ scope: "swing", status: "stop_loss_hit", limit: 10, offset: 0 });
    expect(db.swingSignal.findMany.mock.calls[0][0].where).toEqual({ status: "stop_loss_hit" });
  });
});
