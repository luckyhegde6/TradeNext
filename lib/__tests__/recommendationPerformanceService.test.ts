/**
 * Tests for recommendationPerformanceService (v3.5.0).
 *
 * Covers:
 *   - getPerformanceColumns(): dynamic column metadata
 *   - getPerformanceList(): next-day promotion, filtering, cached responses,
 *     returnPercent JS sorting, BigInt-safety
 *   - archiveRecommendations(): 360-day boundary, snapshot completeness,
 *     idempotency (already-archived trackers skipped), SetNull survival
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"`.
 * SWC (used by next/jest) requires `jest` to be the global variable
 * for `jest.mock()` hoisting to work correctly.
 */

// ─── Mocks (MUST be before any imports — SWC hoists jest.mock) ─────────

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
  dynamicRawQuery: jest.fn(),
}));

// Keep the order-helper observable: the service passes the effective field +
// direction, which is exactly what these tests assert.
jest.mock("@prisma/orm-postgres/orm-client", () => ({
  orderByField: jest.fn((_collection: unknown, field: string, direction: string) => ({ field, direction })),
}));

jest.mock("@/lib/prisma", () => {
  const collection = () => {
    const c: Record<string, jest.Mock> = {};
    for (const m of ["where", "select", "orderBy", "limit", "offset", "include"]) c[m] = jest.fn(() => c);
    for (const m of ["first", "all", "create", "update", "delete", "deleteAndCount", "aggregate"]) c[m] = jest.fn();
    return c;
  };
  const mock: Record<string, any> = {
    orm: {
      public: {
        RecommendationTracker: collection(),
        RecommendationArchive: collection(),
        RecommendationStatusHistory: collection(),
      },
    },
  };
  return { __esModule: true, default: mock, db8: mock };
});

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  getPerformanceColumns,
  getPerformanceList,
  archiveRecommendations,
  ARCHIVE_AFTER_DAYS,
} from "@/lib/services/recommendationPerformanceService";

const db8Mock = require("@/lib/prisma").db8;
const tracker = db8Mock.orm.public.RecommendationTracker as Record<string, jest.Mock>;
const archive = db8Mock.orm.public.RecommendationArchive as Record<string, jest.Mock>;
const history = db8Mock.orm.public.RecommendationStatusHistory as Record<string, jest.Mock>;
const dynamicRawQuery = require("@/lib/db-raw").dynamicRawQuery as jest.Mock;

const { recommendationsCache } = require("@/lib/cache") as {
  recommendationsCache: { get: jest.Mock; set: jest.Mock; del: jest.Mock; flushAll: jest.Mock; keys: jest.Mock };
};

function makeTracker(overrides: Record<string, unknown> = {}) {
  return {
    id: "tracker-1",
    symbol: "RELIANCE",
    status: "tracking",
    timeHorizon: "swing",
    entryPrice: 2500,
    currentPrice: 2600,
    targetPrice: 2750,
    stopLoss: 2375,
    aiRecommendation: "BUY",
    confidence: 72,
    reasoning: "Strong breakout",
    lastCheckedAt: new Date("2026-08-06T10:30:00.000Z"),
    createdAt: new Date("2026-08-01T10:00:00.000Z"),
    ...overrides,
  };
}

describe("recommendationPerformanceService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    recommendationsCache.get.mockReset();
    recommendationsCache.get.mockReturnValue(null);
    recommendationsCache.set.mockReset();
    tracker.all.mockReset();
    tracker.aggregate.mockReset();
    tracker.delete.mockReset();
    archive.all.mockReset();
    archive.all.mockResolvedValue([]);
    archive.create.mockReset();
    history.all.mockReset();
    history.all.mockResolvedValue([]);
    dynamicRawQuery.mockReset();
    recommendationsCache.keys.mockReset();
    recommendationsCache.keys.mockReturnValue([]);
  });

  describe("getPerformanceColumns", () => {
    it("returns the full column set with defaults", () => {
      const cols = getPerformanceColumns();
      expect(cols.length).toBeGreaterThanOrEqual(10);
      expect(cols.some((c) => c.key === "returnPercent" && c.sortable)).toBe(true);
      expect(cols.some((c) => c.key === "symbol" && c.defaultValue)).toBe(true);
      expect(cols.find((c) => c.key === "status")?.filterable).toBe(true);
    });

    it("exposes analysisMode as a default column", () => {
      const col = getPerformanceColumns().find((c) => c.key === "analysisMode");
      expect(col).toBeDefined();
      expect(col?.label).toBe("Analysis Mode");
      expect(col?.defaultValue).toBe(true);
    });
  });

  describe("getPerformanceList", () => {
    // Spec 53 intentionally changed the next-day rule: today's trackers are
    // visible by default (includeToday=true). This replaces the old exclusion test.
    it("includes trackers created today by default (Spec 53)", async () => {
      tracker.all.mockResolvedValue([makeTracker()]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      const res = await getPerformanceList({ limit: 10, offset: 0 });

      expect(tracker.all).toHaveBeenCalledTimes(1);
      // No filters + includeToday → no where predicate at all.
      expect(tracker.where).not.toHaveBeenCalled();
      expect(res.items).toHaveLength(1);
      expect(res.total).toBe(1);
      expect(res.columns.length).toBeGreaterThan(0);
    });

    it("excludes trackers created today when includeToday=false", async () => {
      tracker.all.mockResolvedValue([makeTracker()]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      await getPerformanceList({ limit: 10, includeToday: false });

      const predicate = tracker.where.mock.calls[0][0];
      const lt = jest.fn(() => "CUTOFF");
      predicate({ createdAt: { lt } });
      expect(lt.mock.calls[0][0]).toBeInstanceOf(Date);
    });

    it("computes returnPercent from current vs entry price", async () => {
      tracker.all.mockResolvedValue([makeTracker()]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      const res = await getPerformanceList({});
      expect(res.items[0].returnPercent).toBeCloseTo(4.0, 1); // (2600-2500)/2500*100
    });

    it("bridges null currentPrice from the latest daily_prices close (single batched query)", async () => {
      tracker.all.mockResolvedValue([
        makeTracker({
          id: "t-bridge",
          symbol: "RELIANCE",
          entryPrice: 2500,
          currentPrice: null, // fresh tracker — perf-check cron hasn't run yet
        }),
      ]);
      tracker.aggregate.mockResolvedValue({ n: 1 });
      // One DISTINCT ON batch query returns the latest close
      dynamicRawQuery.mockResolvedValue([{ ticker: "RELIANCE", close: 2625 }]);

      const res = await getPerformanceList({});

      expect(res.items[0].currentPrice).toBe(2625);
      expect(res.items[0].returnPercent).toBeCloseTo(5.0, 1); // (2625-2500)/2500*100
      // One batched bridge query shared across all null-price symbols — no N+1
      expect(dynamicRawQuery).toHaveBeenCalledTimes(1);
    });

    it("does not run the bridge when every tracker already has a currentPrice", async () => {
      tracker.all.mockResolvedValue([makeTracker()]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      await getPerformanceList({});

      expect(dynamicRawQuery).not.toHaveBeenCalled();
    });

    it("gracefully falls back to null currentPrice when the bridge query fails", async () => {
      tracker.all.mockResolvedValue([
        makeTracker({ id: "t-fail", symbol: "RELIANCE", currentPrice: null }),
      ]);
      tracker.aggregate.mockResolvedValue({ n: 1 });
      dynamicRawQuery.mockRejectedValue(new Error("db down"));

      const res = await getPerformanceList({});

      expect(res.items[0].currentPrice).toBeNull();
      expect(res.items[0].returnPercent).toBeNull();
      expect(res.items).toHaveLength(1); // row survives — no crash
    });

    it("applies status / category / recommendation filters to the query", async () => {
      tracker.all.mockResolvedValue([]);
      tracker.aggregate.mockResolvedValue({ n: 0 });

      await getPerformanceList({ status: "target_achieved", category: "btst", recommendation: "BUY" });

      expect(tracker.where).toHaveBeenCalledWith({ status: "target_achieved" });
      expect(tracker.where).toHaveBeenCalledWith({ timeHorizon: "btst" });
      expect(tracker.where).toHaveBeenCalledWith({ aiRecommendation: "BUY" });
    });

    it("queries BOTH active and tracking when the tracking filter is requested", async () => {
      tracker.all.mockResolvedValue([]);
      tracker.aggregate.mockResolvedValue({ n: 0 });

      await getPerformanceList({ status: "tracking" });

      const predicate = tracker.where.mock.calls.at(-1)![0] as (r: {
        status: { in: (v: string[]) => unknown };
      }) => unknown;
      const statusIn = jest.fn(() => "PREDICATE");
      predicate({ status: { in: statusIn } });
      expect(statusIn).toHaveBeenCalledWith(["active", "tracking"]);
    });

    it("rounds legacy float confidence to one decimal", async () => {
      tracker.all.mockResolvedValue([makeTracker({ confidence: 72.345 })]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      const res = await getPerformanceList({});

      expect(res.items[0].confidence).toBe(72.3);
    });

    it("sorts by returnPercent in JS (computed field, not stored)", async () => {
      tracker.all.mockResolvedValue([
        makeTracker({ id: "t1", symbol: "AAA", entryPrice: 100, currentPrice: 110 }), // +10%
        makeTracker({ id: "t2", symbol: "BBB", entryPrice: 100, currentPrice: 95 }), // -5%
        makeTracker({ id: "t3", symbol: "CCC", entryPrice: 100, currentPrice: 130 }), // +30%
      ]);
      tracker.aggregate.mockResolvedValue({ n: 3 });

      const res = await getPerformanceList({ sort: "returnPercent", order: "desc" });
      expect(res.items.map((i) => i.symbol)).toEqual(["CCC", "AAA", "BBB"]);
    });

    it("orders by INVERTED createdAt when sorting on the computed daysTracked field (regression: passed raw daysTracked to Prisma → 500; and createdAt direction flip — daysTracked is inverse-monotonic with createdAt)", async () => {
      tracker.all.mockResolvedValue([makeTracker()]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      await getPerformanceList({ sort: "daysTracked", order: "desc" });

      // Never pass the computed field to Prisma. daysTracked = floor((now-createdAt)/day)+1,
      // so DESC daysTracked (largest first = oldest) must map to createdAt ASC.
      expect(tracker.orderBy).toHaveBeenCalledWith({ field: "createdAt", direction: "asc" });

      // And daysTracked ASC (smallest first = newest) maps to createdAt DESC.
      await getPerformanceList({ sort: "daysTracked", order: "asc" });
      expect(tracker.orderBy).toHaveBeenLastCalledWith({ field: "createdAt", direction: "desc" });
    });

    it("caches the response and serves subsequent calls from cache", async () => {
      tracker.all.mockResolvedValue([makeTracker()]);
      tracker.aggregate.mockResolvedValue({ n: 1 });

      await getPerformanceList({ limit: 25, offset: 0 });
      expect(recommendationsCache.set).toHaveBeenCalledTimes(1);

      // Second call with same params hits the cache — no extra DB query
      recommendationsCache.get.mockReturnValueOnce({
        items: [makeTracker()],
        total: 1,
        columns: [],
      });
      await getPerformanceList({ limit: 25, offset: 0 });
      expect(tracker.all).toHaveBeenCalledTimes(1);
    });
  });

  describe("archiveRecommendations", () => {
    const oldTracker = makeTracker({
      id: "old-1",
      createdAt: new Date(Date.now() - (ARCHIVE_AFTER_DAYS + 10) * 24 * 60 * 60 * 1000),
      status: "tracking",
      currentPrice: 2800,
      entryPrice: 2500,
      symbol: "RELIANCE",
      timeHorizon: "swing",
      aiRecommendation: "BUY",
      confidence: 70,
      reasoning: "old",
    });

    it("archives trackers older than 360 days and hard-deletes them", async () => {
      tracker.all.mockResolvedValue([oldTracker]);
      archive.all.mockResolvedValue([]); // nothing archived yet
      history.all.mockResolvedValue([
        {
          previousStatus: "active",
          newStatus: "tracking",
          triggerSource: "backfill",
          metadata: {},
          createdAt: new Date("2026-08-01T10:00:00.000Z"),
        },
      ]);
      archive.create.mockResolvedValue({ id: "arch-1" });
      tracker.delete.mockResolvedValue({ id: "old-1" });

      const result = await archiveRecommendations();

      expect(result.archived).toBe(1);
      expect(archive.create).toHaveBeenCalledTimes(1);
      const snapshot = archive.create.mock.calls[0][0];
      expect(snapshot.symbol).toBe("RELIANCE");
      expect(snapshot.trackerId).toBe("old-1");
      expect(snapshot.finalStatus).toBe("tracking");
      expect(snapshot.archivedReason).toBe("age_360d");
      // Status history frozen as JSON with ISO dates
      expect(snapshot.statusHistory).toHaveLength(1);
      expect(typeof snapshot.statusHistory[0].createdAt).toBe("string");
      // returnPercent snapshot: (2800-2500)/2500*100 = 12
      expect(snapshot.returnPercent).toBe(12);
      expect(tracker.where).toHaveBeenCalledWith({ id: "old-1" });
      expect(tracker.delete).toHaveBeenCalledTimes(1);
      // Tracker writes invalidate the shared recommendations cache.
      expect(recommendationsCache.flushAll).toHaveBeenCalled();
    });

    it("is idempotent — skips trackers already snapshotted", async () => {
      tracker.all.mockResolvedValue([oldTracker]);
      // trackerId already exists in archives → skip
      archive.all.mockResolvedValue([{ trackerId: "old-1" }]);

      const result = await archiveRecommendations();

      expect(result.archived).toBe(0);
      expect(archive.create).not.toHaveBeenCalled();
      expect(tracker.delete).not.toHaveBeenCalled();
    });

    it("does nothing when no trackers are eligible", async () => {
      tracker.all.mockResolvedValue([]);

      const result = await archiveRecommendations();

      expect(result.archived).toBe(0);
      expect(archive.create).not.toHaveBeenCalled();
    });

    it("keeps trackers younger than 360 days untouched", async () => {
      // The age filter is a DB predicate; assert the sweep queries with a
      // cutoff ~ARCHIVE_AFTER_DAYS in the past.
      tracker.all.mockResolvedValue([]);

      const result = await archiveRecommendations();

      expect(result.archived).toBe(0);
      expect(tracker.delete).not.toHaveBeenCalled();
      const predicate = tracker.where.mock.calls[0][0];
      const lte = jest.fn(() => "CUTOFF");
      predicate({ createdAt: { lte } });
      const cutoff = lte.mock.calls[0][0] as Date;
      const expected = Date.now() - ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000;
      expect(Math.abs(cutoff.getTime() - expected)).toBeLessThan(5000);
    });
  });
});
