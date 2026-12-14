/* @jest-environment node */

/**
 * Public market watch route (Spec 55 T4).
 *
 * Contract: only `isActive` (published) StockRecommendation rows, minimal safe
 * fields (no createdBy/entryRange/... PII-ish columns), no-store, and a
 * graceful empty list when the database fails.
 */

import { GET } from "@/app/api/market-watch/route";
import prisma from "@/lib/prisma";

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    orm: {
      public: {
        StockRecommendation: {
          where: jest.fn(),
          orderBy: jest.fn(),
          all: jest.fn(),
        },
      },
    },
  },
}));

const model = (
  prisma as unknown as {
    orm: {
      public: {
        StockRecommendation: {
          where: jest.Mock;
          orderBy: jest.Mock;
          all: jest.Mock;
        };
      };
    };
  }
).orm.public.StockRecommendation;

beforeEach(() => {
  jest.clearAllMocks();
  model.where.mockReturnValue({ orderBy: model.orderBy });
  model.orderBy.mockReturnValue({ all: model.all });
});

describe("GET /api/market-watch", () => {
  it("queries only active rows and returns minimal safe fields", async () => {
    model.all.mockResolvedValue([
      {
        id: "rec-1",
        symbol: "TCS",
        recommendation: "BUY",
        targetPrice: "4200.00",
        analysis: "Breakout above resistance",
        imageUrl: null,
        updatedAt: new Date("2026-12-13T05:00:00.000Z"),
        isActive: true,
        createdBy: 42,
        entryRange: "4000-4100",
      },
    ]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(model.where).toHaveBeenCalledWith({ isActive: true });

    const body = await res.json();
    expect(body.items).toEqual([
      {
        symbol: "TCS",
        recommendation: "BUY",
        targetPrice: "4200.00",
        analysis: "Breakout above resistance",
        imageUrl: null,
        updatedAt: "2026-12-13T05:00:00.000Z",
      },
    ]);
    expect(body.items[0]).not.toHaveProperty("createdBy");
    expect(body.items[0]).not.toHaveProperty("entryRange");
    expect(body.items[0]).not.toHaveProperty("isActive");
  });

  it("sends Cache-Control: no-store", async () => {
    model.all.mockResolvedValue([]);

    const res = await GET();

    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns an empty list instead of failing when the database errors", async () => {
    model.all.mockRejectedValue(new Error("db down"));

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
