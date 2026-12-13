import { render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import MarketWatchWidget from "../MarketWatchWidget";

const mockFetch = global.fetch as jest.Mock;

function renderWidget() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MarketWatchWidget />
    </SWRConfig>,
  );
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe("MarketWatchWidget", () => {
  it("renders published items with target and provenance plus an admin link", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [
          {
            symbol: "TCS",
            recommendation: "BUY",
            targetPrice: "4200.00",
            analysis: "Breakout above resistance",
            imageUrl: null,
            updatedAt: "2026-12-13T05:00:00.000Z",
          },
        ],
      }),
    });

    renderWidget();

    expect(await screen.findByText("TCS")).toBeInTheDocument();
    expect(screen.getByText(/4200/)).toBeInTheDocument();
    expect(screen.getByText(/Published by admin/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /manage/i })).toHaveAttribute(
      "href",
      "/admin/recommendations",
    );
  });

  it("shows an explicit empty state when nothing is published", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ items: [] }) });

    renderWidget();

    expect(await screen.findByText(/no market watch items/i)).toBeInTheDocument();
  });

  it("shows a retryable error state when the request fails", async () => {
    mockFetch.mockRejectedValue(new Error("network down"));

    renderWidget();

    expect(await screen.findByText(/could not load market watch/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
