import { render, screen } from "@testing-library/react";
import useSWR from "swr";
import MarketOverview, { nseChartUrl } from "../MarketOverview";

jest.mock("swr", () => ({ __esModule: true, default: jest.fn() }));

const mockUseSWR = useSWR as jest.Mock;

type SwrState = {
  data?: unknown;
  error?: Error;
  isLoading?: boolean;
  mutate?: jest.Mock;
};

function mockResponses(responses: Record<string, SwrState>) {
  mockUseSWR.mockImplementation((url: string) => ({
    mutate: jest.fn(),
    isLoading: false,
    ...(responses[url] ?? {}),
  }));
}

const INDEX_OK: SwrState = {
  data: {
    indexName: "NIFTY 50",
    lastPrice: "25987.65",
    change: "108.2",
    pChange: "0.42",
    marketStatus: "Open",
  },
};

const MOST_ACTIVE_OK: SwrState = {
  data: { data: [{ symbol: "RELIANCE", ltp: 2900.5, pChange: 1.25 }] },
};

const GAINERS_OK: SwrState = {
  data: { data: [{ symbol: "INFY", ltp: 1800, pChange: 2.5 }] },
};

const LOSERS_OK: SwrState = {
  data: { data: [{ symbol: "TCS", ltp: 4000, pChange: -1.75 }] },
};

const NEWS_OK: SwrState = {
  data: {
    india: [
      {
        id: "n1",
        title: "Nifty closes higher",
        summary: "Markets end in the green",
        source: "Livemint",
        url: "https://news.example/1",
        publishedAt: "2026-12-13T10:00:00.000Z",
      },
    ],
  },
};

beforeEach(() => {
  mockUseSWR.mockReset();
});

describe("nseChartUrl", () => {
  it("builds the NSE charting deep link with the series suffix", () => {
    expect(nseChartUrl("RELIANCE", "EQ")).toBe(
      "https://charting.nseindia.in/?symbol=RELIANCE-EQ",
    );
    expect(nseChartUrl("3IINFOLTD", "BE")).toBe(
      "https://charting.nseindia.in/?symbol=3IINFOLTD-BE",
    );
  });
});

describe("MarketOverview", () => {
  it("renders the index quote, mover rows with company names and the news rail", () => {
    mockResponses({
      "/api/nse/index/NIFTY%2050": INDEX_OK,
      "/api/nse/most-active": MOST_ACTIVE_OK,
      "/api/nse/gainers": GAINERS_OK,
      "/api/nse/losers": LOSERS_OK,
      "/api/news/market": NEWS_OK,
    });

    render(<MarketOverview />);

    // Quote header
    expect(screen.getByRole("heading", { name: "NIFTY 50" })).toBeInTheDocument();
    expect(screen.getByText("25,987.65")).toBeInTheDocument();
    expect(screen.getByText(/\+0\.42%/)).toBeInTheDocument();

    // Mover rows: symbol, company name via getNseScrip, price, signed %, arrow
    expect(screen.getByText("Reliance Industries Limited")).toBeInTheDocument();
    expect(screen.getByText("₹2,900.50")).toBeInTheDocument();
    expect(screen.getByText("+1.25%")).toBeInTheDocument();
    expect(screen.getByText("Infosys Limited")).toBeInTheDocument();
    expect(screen.getByText("Tata Consultancy Services Limited")).toBeInTheDocument();
    expect(screen.getByText("-1.75%")).toBeInTheDocument();
    expect(screen.getAllByText("▲").length).toBeGreaterThan(0);
    expect(screen.getAllByText("▼").length).toBeGreaterThan(0);

    // Chart deep link opens NSE charting in a new tab, safely.
    const chartLink = screen.getByRole("link", { name: "RELIANCE" });
    expect(chartLink).toHaveAttribute("href", "https://charting.nseindia.in/?symbol=RELIANCE-EQ");
    expect(chartLink).toHaveAttribute("target", "_blank");
    expect(chartLink).toHaveAttribute("rel", "noopener noreferrer");

    // News rail
    expect(screen.getByRole("link", { name: "Nifty closes higher" })).toHaveAttribute(
      "href",
      "https://news.example/1",
    );
    expect(screen.getByText(/Livemint/)).toBeInTheDocument();
  });

  it("renders explicit loading, empty and error states per panel", () => {
    mockResponses({
      "/api/nse/index/NIFTY%2050": { data: null },
      "/api/nse/most-active": { isLoading: true },
      "/api/nse/gainers": { data: { data: [] } },
      "/api/nse/losers": { error: new Error("boom") },
      "/api/news/market": { error: new Error("boom") },
    });

    render(<MarketOverview />);

    expect(screen.getByText("NIFTY 50 quote is unavailable right now.")).toBeInTheDocument();
    expect(screen.getByText("No data right now.")).toBeInTheDocument();
    expect(screen.getByText("Could not load daily losers.")).toBeInTheDocument();
    expect(screen.getByText("Could not load market news.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(2);
  });
});
