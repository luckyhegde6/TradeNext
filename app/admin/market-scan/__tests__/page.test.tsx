import { fireEvent, render, screen, within } from "@testing-library/react";
import AdminMarketScanPage from "../page";

const mockFetch = global.fetch as jest.Mock;

const slot = {
  id: "slot-1",
  tradingDate: "2026-12-13",
  slot: "09:30",
  status: "ok",
  totalCount: 2,
  readyCount: 1,
  reducedCount: 1,
  unavailableCount: 0,
  durationMs: 1000,
  error: null,
  createdAt: "2026-12-13T04:00:00.000Z",
  items: [
    {
      id: "i1",
      symbol: "TCS",
      companyName: "Tata Consultancy Services",
      category: "gainers",
      ltp: 100,
      pChange: 2.5,
      predictionStatus: "ready",
      recommendation: "BUY",
      targetPrice: 110,
      stopLoss: 95,
      confidence: 60,
      analysisMode: "Prediction Targets",
      added: false,
      posted: false,
    },
    {
      id: "i2",
      symbol: "INFY",
      companyName: "Infosys",
      category: "losers",
      ltp: 200,
      pChange: -1.5,
      predictionStatus: "reduced",
      recommendation: "SELL",
      targetPrice: 190,
      stopLoss: 210,
      confidence: 45,
      analysisMode: "Prediction Targets",
      added: false,
      posted: false,
    },
  ],
};

function mockApi(
  overrides: { get?: unknown; post?: unknown } = {},
): void {
  mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      return {
        ok: true,
        json: async () =>
          overrides.post ?? { success: true, runId: "run-1", telegramSent: 2, outcomes: [] },
      };
    }
    return { ok: true, json: async () => overrides.get ?? { success: true, slots: [slot] } };
  });
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe("AdminMarketScanPage", () => {
  it("renders category counts, opens a drilldown and enables actions after selecting a row", async () => {
    mockApi();
    render(<AdminMarketScanPage />);

    const gainersCard = await screen.findByRole("button", { name: /Gainers/ });
    expect(within(gainersCard).getByText("1")).toBeInTheDocument();

    fireEvent.click(gainersCard);

    expect(screen.getByText("TCS")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "TCS" })).toHaveAttribute("href", "/company/TCS");
    expect(screen.getByRole("link", { name: "NSE ↗" })).toHaveAttribute(
      "href",
      "https://charting.nseindia.in/?symbol=TCS-EQ",
    );

    const addButton = screen.getByRole("button", { name: "Add to recommendations" });
    expect(addButton).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select TCS" }));

    expect(addButton).toBeEnabled();
    expect(screen.getByRole("button", { name: "Post" })).toBeEnabled();
  });

  it("requires a reason and explicit confirmation in the post dialog", async () => {
    mockApi();
    render(<AdminMarketScanPage />);

    fireEvent.click(await screen.findByRole("button", { name: /Gainers/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select TCS" }));
    fireEvent.click(screen.getByRole("button", { name: "Post" }));

    const dialog = screen.getByRole("dialog");
    const confirmButton = within(dialog).getByRole("button", { name: "Post" });
    expect(confirmButton).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: "Breakout" } });
    expect(confirmButton).toBeDisabled();

    fireEvent.click(within(dialog).getByRole("checkbox"));
    expect(confirmButton).toBeEnabled();

    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({
            success: true,
            runId: "run-1",
            telegramSent: 2,
            outcomes: [{ symbol: "TCS", status: "posted", message: "Posted" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ success: true, slots: [slot] }) };
    });

    fireEvent.click(confirmButton);

    expect(await screen.findByText(/Telegram sent to 2 subscriber/)).toBeInTheDocument();
    const postCall = mockFetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(postCall[1].body)).toEqual({
      action: "post",
      slotId: "slot-1",
      symbols: ["TCS"],
      reason: "Breakout",
      confirm: true,
    });
  });

  it("queues a scan from Run now without running it in-request", async () => {
    mockApi({ post: { queued: true, taskId: "task-9" } });
    render(<AdminMarketScanPage />);

    await screen.findByRole("button", { name: /Gainers/ });
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));

    expect(await screen.findByText(/task task-9/)).toBeInTheDocument();
    const postCall = mockFetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(postCall[1].body)).toEqual({ action: "run_now" });
  });

  it("shows explicit empty and retryable error states", async () => {
    mockApi({ get: { success: true, slots: [] } });
    const { unmount } = render(<AdminMarketScanPage />);
    expect(await screen.findByText(/No scan slots yet/)).toBeInTheDocument();
    unmount();

    mockFetch.mockRejectedValue(new Error("network down"));
    render(<AdminMarketScanPage />);
    expect(await screen.findByText(/Could not load scan slots/)).toBeInTheDocument();

    mockApi();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: /Gainers/ })).toBeInTheDocument();
  });
});
