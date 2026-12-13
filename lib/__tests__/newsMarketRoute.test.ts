/* @jest-environment node */

/**
 * /api/news/market (Spec 55 T2): fabricated fallback headlines were removed.
 * A failing source now contributes nothing; RSS partners merge with NSE
 * announcements and duplicates are collapsed by URL.
 */

import { GET } from "@/app/api/news/market/route";
import { nseFetch } from "@/lib/nse-client";
import { fetchMarketRss } from "@/lib/services/news/rss";

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("@/lib/nse-client", () => ({ nseFetch: jest.fn() }));
jest.mock("@/lib/services/news/rss", () => ({ fetchMarketRss: jest.fn() }));

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    orm: {
      public: {
        MarketSnapshot: {
          where: jest.fn(() => ({
            orderBy: jest.fn(() => ({ first: jest.fn().mockResolvedValue(null) })),
          })),
          upsert: jest.fn().mockResolvedValue({}),
        },
      },
    },
  },
}));

const mockNseFetch = nseFetch as jest.Mock;
const mockFetchMarketRss = fetchMarketRss as jest.Mock;
const mockFetch = global.fetch as jest.Mock;

const get = (qs = "") => GET(new Request(`http://localhost/api/news/market${qs}`));

beforeEach(() => {
  jest.clearAllMocks();
  mockFetchMarketRss.mockResolvedValue([]);
  mockFetch.mockReset();
});

describe("GET /api/news/market", () => {
  it("returns empty lists instead of fabricated headlines when every source fails", async () => {
    mockNseFetch.mockRejectedValue(new Error("nse down"));
    mockFetch.mockRejectedValue(new Error("tradingview down"));

    const body = await (await get("?force=true")).json();

    expect(body).toEqual({ india: [], global: [] });
  });

  it("merges RSS and NSE announcements into india, deduped by URL", async () => {
    mockFetchMarketRss.mockResolvedValue([
      {
        id: "https://partner/story-1",
        title: "RSS story",
        summary: "From a partner",
        source: "Livemint",
        url: "https://partner/story-1",
        publishedAt: "2026-12-13T10:00:00.000Z",
      },
    ]);
    mockNseFetch.mockResolvedValue([
      {
        seq_id: "1",
        symbol: "ABC",
        desc: "Board meeting",
        an_dt: "12-Dec-2026 09:00:00",
        attchmntFile: "https://nse/announcement-1",
      },
      {
        seq_id: "2",
        symbol: "ABC",
        desc: "Duplicate URL",
        an_dt: "12-Dec-2026 08:00:00",
        attchmntFile: "https://partner/story-1",
      },
    ]);
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          { id: "g1", title: "Global story", published: 1765620000, source: "Reuters", url: "" },
        ],
      }),
    });

    const body = await (await get("?force=true")).json();

    expect(body.india).toHaveLength(2);
    expect(body.india[0]).toMatchObject({ title: "RSS story", source: "Livemint" });
    expect(body.india.map((n: { url: string }) => n.url)).toContain("https://nse/announcement-1");
    expect(body.global).toHaveLength(1);
    expect(body.global[0]).toMatchObject({ title: "Global story", source: "Reuters" });
  });
});
