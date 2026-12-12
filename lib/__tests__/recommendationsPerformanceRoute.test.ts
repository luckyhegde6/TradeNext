/* @jest-environment node */

/**
 * Public performance route query contract: "active" is the dominant real
 * tracker status, "expired" exists too, and legacy "tracking" stays accepted.
 */

jest.mock("@/lib/services/recommendationPerformanceService", () => ({
  getPerformanceList: jest.fn(async () => ({ items: [], total: 0, columns: [] })),
}));

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { NextRequest } from "next/server";
import { GET } from "@/app/api/recommendations/performance/route";
import { getPerformanceList } from "@/lib/services/recommendationPerformanceService";

const mockList = getPerformanceList as jest.Mock;

function req(qs: string) {
  return new NextRequest(`http://localhost/api/recommendations/performance${qs}`);
}

describe("GET /api/recommendations/performance", () => {
  beforeEach(() => mockList.mockClear());

  it.each(["active", "tracking", "expired", "target_achieved", "stop_loss_hit"])(
    "accepts the %s status filter",
    async (status) => {
      const res = await GET(req(`?status=${status}`));
      expect(res.status).toBe(200);
      expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ status }));
    },
  );

  it("rejects an unknown status with 400", async () => {
    const res = await GET(req("?status=bogus"));
    expect(res.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  it("passes scope=swing and coerces includeToday=false", async () => {
    const res = await GET(req("?scope=swing&includeToday=false"));
    expect(res.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "swing", includeToday: false }),
    );
  });

  it.each(["scope=bogus", "includeToday=yes"])(
    "rejects invalid %s with 400",
    async (qs) => {
      const res = await GET(req(`?${qs}`));
      expect(res.status).toBe(400);
      expect(mockList).not.toHaveBeenCalled();
    },
  );
});
