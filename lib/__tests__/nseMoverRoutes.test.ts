/* @jest-environment node */

/**
 * Route-level fallback tests for the NSE mover endpoints. `nseFetchSWR` and the
 * logger are mocked; only the route plumbing (normalize + empty fallback) runs.
 */

import { GET as getVolumeGainers } from "@/app/api/nse/volume-gainers/route";
import { GET as getPriceBandHitters } from "@/app/api/nse/price-band-hitters/route";
import { GET as get52WeekHigh } from "@/app/api/nse/52-week-high/route";
import { nseFetchSWR } from "@/lib/nse-swr";

jest.mock("@/lib/nse-swr", () => ({ nseFetchSWR: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const swr = nseFetchSWR as jest.MockedFunction<typeof nseFetchSWR>;

beforeEach(() => {
  swr.mockReset();
});

describe("NSE mover routes", () => {
  it("volume-gainers returns normalized data on success", async () => {
    swr.mockResolvedValue({ data: { data: [{ symbol: "ABC", ltp: 10 }] }, stale: true });
    const res = await getVolumeGainers();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [{ symbol: "ABC", companyName: "", volume: "", week1AvgVolume: 0, week1volChange: 0, week2AvgVolume: 0, week2volChange: 0, ltp: 10, pChange: 0, turnover: "" }], stale: true });
  });

  it("volume-gainers returns empty fallback when NSE fails", async () => {
    swr.mockRejectedValue(new Error("boom"));
    const res = await getVolumeGainers();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ data: [], stale: false });
  });

  it("price-band-hitters returns empty shape when NSE fails", async () => {
    swr.mockRejectedValue(new Error("boom"));
    const res = await getPriceBandHitters();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      upper: [],
      lower: [],
      both: [],
      data: [],
      count: { TOTAL: 0, UPPER: 0, LOWER: 0, BOTH: 0 },
      stale: false,
    });
  });

  it("price-band-hitters passes normalized rows through", async () => {
    swr.mockResolvedValue({ data: { upper: { AllSec: { data: [{ symbol: "ABC", ltp: "1.5" }] } }, count: { TOTAL: 1 } }, stale: false });
    const body = await (await getPriceBandHitters()).json();
    expect(body.upper[0]).toMatchObject({ symbol: "ABC", ltp: 1.5 });
    expect(body.count.TOTAL).toBe(1);
  });

  it("52-week-high merges the two endpoints and marks stale", async () => {
    // Promise.all calls the count endpoint first, then the rows endpoint.
    swr.mockResolvedValueOnce({ data: { high: 5, low: 2 }, stale: false });
    swr.mockResolvedValueOnce({
      data: { high: 5, data: [{ symbol: "ABC", comapnyName: "ABC Ltd", prevHLDate: "-" }], timestamp: "11-Dec-2026 16:00:00" },
      stale: true,
    });
    const body = await (await get52WeekHigh()).json();
    expect(body).toMatchObject({ high: 5, low: 2, stale: true, timestamp: "11-Dec-2026 16:00:00" });
    expect(body.data[0]).toMatchObject({ symbol: "ABC", companyName: "ABC Ltd", prevHLDate: null });
    expect(swr).toHaveBeenCalledTimes(2);
  });

  it("52-week-high returns empty fallback when NSE fails", async () => {
    swr.mockRejectedValue(new Error("boom"));
    const res = await get52WeekHigh();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ high: 0, low: 0, data: [], stale: false });
  });
});
