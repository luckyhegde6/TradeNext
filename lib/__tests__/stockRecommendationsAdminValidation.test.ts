/* @jest-environment node */

/**
 * Admin stock-recommendations Zod validation (Spec 55 T4).
 *
 * Admin auth and the existing create/update behavior stay intact; only input
 * validation is added (symbol required, numeric fields optional numeric,
 * isActive boolean).
 */

import { POST, PUT } from "@/app/api/admin/stock-recommendations/route";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";

jest.mock("@/lib/auth", () => ({ __esModule: true, auth: jest.fn() }));

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    orm: {
      public: {
        StockRecommendation: {
          create: jest.fn(),
          where: jest.fn(),
        },
      },
    },
  },
}));

const model = (
  prisma as unknown as {
    orm: {
      public: {
        StockRecommendation: { create: jest.Mock; where: jest.Mock };
      };
    };
  }
).orm.public.StockRecommendation;

const mockCreate = model.create;
const mockUpdate = jest.fn();

function jsonRequest(method: string, body: unknown) {
  return new Request("http://localhost/api/admin/stock-recommendations", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue({ user: { id: "admin-1", role: "admin" } });
  model.where.mockReturnValue({ update: mockUpdate });
});

describe("admin auth is checked before validation", () => {
  it("rejects a non-admin even with an invalid body (403, no write)", async () => {
    (auth as jest.Mock).mockResolvedValue({ user: { id: "u1", role: "user" } });

    const res = await POST(jsonRequest("POST", {}));

    expect(res.status).toBe(403);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/stock-recommendations validation", () => {
  it("rejects a missing symbol with 400 and no write", async () => {
    const res = await POST(jsonRequest("POST", { recommendation: "BUY" }));

    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("rejects a non-numeric target price with 400 and no write", async () => {
    const res = await POST(jsonRequest("POST", { symbol: "TCS", targetPrice: "abc" }));

    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("creates an active, uppercased recommendation on valid input (behavior kept)", async () => {
    mockCreate.mockResolvedValue({ id: "rec-1", symbol: "TCS" });

    const res = await POST(
      jsonRequest("POST", { symbol: "tcs", recommendation: "BUY", targetPrice: 100 }),
    );

    expect(res.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "TCS",
        isActive: true,
        targetPrice: "100",
      }),
    );
  });
});

describe("PUT /api/admin/stock-recommendations validation", () => {
  it("keeps the missing-id 400", async () => {
    const res = await PUT(jsonRequest("PUT", { isActive: true }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing id" });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean isActive with 400 and no write", async () => {
    const res = await PUT(jsonRequest("PUT", { id: "rec-1", isActive: "yes" }));

    expect(res.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("still toggles publishing (isActive) on valid input", async () => {
    mockUpdate.mockResolvedValue({ id: "rec-1", isActive: false });

    const res = await PUT(jsonRequest("PUT", { id: "rec-1", isActive: false }));

    expect(res.status).toBe(200);
    expect(model.where).toHaveBeenCalledWith({ id: "rec-1" });
    expect(mockUpdate).toHaveBeenCalledWith({ isActive: false });
  });
});
