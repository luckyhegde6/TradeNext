import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import DecisionEngineTuningClient from "../DecisionEngineTuningClient";

// Recharts needs a real layout engine; render lightweight boxes in jsdom.
jest.mock("recharts", () => {
  const React = require("react");
  const Box = (props: { children?: unknown }) => React.createElement("div", null, props.children as never);
  const Empty = () => null;
  return {
    ResponsiveContainer: Box,
    LineChart: Box,
    Line: Empty,
    XAxis: Empty,
    YAxis: Empty,
    CartesianGrid: Empty,
    Tooltip: Empty,
  };
});

const mockFetch = global.fetch as jest.Mock;

type Route = { status?: number; body: unknown };

function installFetch(routes: (url: string) => Route | null) {
  mockFetch.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const route = routes(url);
    if (!route) {
      return Promise.resolve({
        ok: false,
        status: 404,
        json: async () => ({ success: false, error: "not found" }),
      });
    }
    const status = route.status ?? 200;
    return Promise.resolve({ ok: status < 400, status, json: async () => route.body });
  });
}

const data = (value: unknown): Route => ({ body: { success: true, data: value } });
const raw = (value: Record<string, unknown>): Route => ({ body: { success: true, ...value } });

const dailyConfig = {
  version: 3,
  paramSetId: "ps_daily_3",
  scope: "daily",
  featureFlag: "enabled",
  params: [
    {
      key: "FALLBACK_MIN_CONFIDENCE",
      label: "Fallback min confidence",
      unit: "%",
      source: "fallbackAnalysis",
      affects: ["daily", "swing"],
      current: 45,
      baseline: 50,
      min: 0,
      max: 100,
      step: 1,
      default: 40,
      available: true,
    },
  ],
  history: [
    { id: "ps_daily_3", version: 3, status: "active" },
    { id: "ps_daily_2", version: 2, status: "superseded" },
  ],
};

const swingConfig = {
  ...dailyConfig,
  scope: "swing",
  version: 1,
  paramSetId: "ps_swing_1",
  history: [{ id: "ps_swing_1", version: 1, status: "active" }],
};

const dailyAnalytics = {
  scope: "daily",
  cards: [
    { key: "totalRuns", label: "Total Runs", value: 12 },
    { key: "activeTrackers", label: "Active Trackers", value: 34 },
    { key: "targetAchieved", label: "Target Achieved", value: 3 },
    { key: "stopLossHit", label: "Stop Loss Hit", value: 1 },
  ],
  series: [
    { date: "2026-12-01", runs: 2, targetHit: 1, stopHit: 0, hitRate: 1 },
    { date: "2026-12-02", runs: 1, targetHit: 0, stopHit: 1, hitRate: 0 },
  ],
  seriesKind: "daily-transitions",
  attribution: "aggregate",
  status: "ok",
};

const swingAnalytics = {
  scope: "swing",
  cards: [
    { key: "totalJobs", label: "Total Jobs", value: 5 },
    { key: "activeSignals", label: "Active Signals", value: 8 },
    { key: "targetAchieved", label: "Target Achieved", value: 0 },
    { key: "stopLossHit", label: "Stop Loss Hit", value: 0 },
    { key: "expired", label: "Expired", value: 2 },
  ],
  series: [{ date: "2026-12-01", active: 0, targetHit: 0, stopHit: 0, expired: 0 }],
  seriesKind: "swing-cohort",
  attribution: "aggregate",
  status: "insufficient-data",
  reason: "No recorded activity in this window.",
};

const drilldownBase = {
  scope: "daily",
  total: 26,
  limit: 25,
  offset: 0,
  hasMore: true,
  rows: [
    {
      id: "r1",
      symbol: "ALLCO",
      status: "active",
      entryPrice: 100,
      currentPrice: 104,
      targetPrice: 110,
      stopLoss: 95,
      returnPercent: 4,
      confidence: 80,
      analysisMode: "AI Targets",
      lastCheckedAt: "2026-12-01T10:00:00.000Z",
      createdAt: "2026-12-01T09:00:00.000Z",
    },
  ],
};

const perfColumns = [
  { key: "symbol", label: "Symbol", sortable: true },
  { key: "status", label: "Status" },
  { key: "confidence", label: "Confidence" },
];

const activeSignals = {
  items: [{ id: "s1", symbol: "TCS", status: "active", confidence: 88, returnPercent: 4.2 }],
  total: 1,
  columns: perfColumns,
};

const stopHits = {
  items: [
    { id: "s2", symbol: "INFY", status: "stop_loss_hit" },
    { id: "s3", symbol: "INFY", status: "stop_loss_hit" },
    { id: "s4", symbol: "SBIN", status: "stop_loss_hit" },
  ],
  total: 3,
  columns: perfColumns,
};

const allSignals = {
  items: [{ id: "s5", symbol: "HDFC", status: "active", confidence: 70 }],
  total: 60,
  columns: perfColumns,
};

function defaultRoutes(url: string): Route | null {
  if (url.includes("/api/admin/decision-engine-tuning/config")) {
    return data(url.includes("scope=swing") ? swingConfig : dailyConfig);
  }
  if (url.includes("/api/admin/decision-engine-tuning/analytics")) {
    return data(url.includes("scope=swing") ? swingAnalytics : dailyAnalytics);
  }
  if (url.includes("/api/admin/decision-engine-tuning/drilldown")) {
    const symbol = url.includes("status=target_achieved") ? "TARGETCO" : "ALLCO";
    return data({ ...drilldownBase, rows: [{ ...drilldownBase.rows[0], symbol }] });
  }
  if (url.includes("/api/recommendations/performance")) {
    if (url.includes("status=active")) return raw(activeSignals);
    if (url.includes("status=stop_loss_hit")) return raw(stopHits);
    return raw(allSignals);
  }
  return null;
}

beforeEach(() => {
  mockFetch.mockReset();
  installFetch(defaultRoutes);
});

describe("DecisionEngineTuningClient", () => {
  it("renders Daily and Swing scope tabs and refetches analytics for the selected scope", async () => {
    render(<DecisionEngineTuningClient />);

    expect(screen.getByRole("tab", { name: "Daily" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByTestId("card-totalRuns")).toHaveTextContent("12");

    fireEvent.click(screen.getByRole("tab", { name: "Swing" }));

    expect(screen.getByRole("tab", { name: "Swing" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByTestId("card-totalJobs")).toHaveTextContent("5");
    await waitFor(() =>
      expect(
        mockFetch.mock.calls.some(([u]) => String(u).includes("analytics?scope=swing")),
      ).toBe(true),
    );
  });

  it("derives hit rate from target/stop cards", async () => {
    render(<DecisionEngineTuningClient />);
    expect(await screen.findByTestId("card-hitRate")).toHaveTextContent("75.0%");
  });

  it("does not invent a hit rate when nothing was judged", async () => {
    installFetch((url) =>
      url.includes("/analytics") ? data(swingAnalytics) : defaultRoutes(url),
    );
    render(<DecisionEngineTuningClient />);
    fireEvent.click(screen.getByRole("tab", { name: "Swing" }));

    expect(await screen.findByTestId("card-hitRate")).toHaveTextContent("INSUFFICIENT DATA");
  });

  it("renders the chart only when the series has data", async () => {
    render(<DecisionEngineTuningClient />);
    expect(await screen.findByTestId("performance-chart")).toBeInTheDocument();
  });

  it("shows INSUFFICIENT DATA instead of a chart when the series is empty", async () => {
    installFetch((url) =>
      url.includes("/analytics") ? data(swingAnalytics) : defaultRoutes(url),
    );
    render(<DecisionEngineTuningClient />);
    fireEvent.click(screen.getByRole("tab", { name: "Swing" }));

    expect(await screen.findByTestId("analytics-insufficient")).toBeInTheDocument();
    expect(screen.queryByTestId("performance-chart")).not.toBeInTheDocument();
  });

  it("opens the drilldown filtered by status when a card is clicked", async () => {
    render(<DecisionEngineTuningClient />);

    expect(screen.queryByText("TARGETCO")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByTestId("card-targetAchieved"));

    expect(await screen.findByText("TARGETCO")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        mockFetch.mock.calls.some(
          ([u]) => String(u).includes("/drilldown?") && String(u).includes("status=target_achieved"),
        ),
      ).toBe(true),
    );
  });

  it("opens the drilldown for an IST day when a chart point row is chosen", async () => {
    render(<DecisionEngineTuningClient />);

    fireEvent.click(await screen.findByTestId("point-2026-12-01"));

    await waitFor(() => {
      const call = mockFetch.mock.calls
        .map(([u]) => String(u))
        .find((u) => u.includes("/drilldown?"));
      expect(call).toContain("from=");
      expect(call).toContain("to=");
    });
  });

  it("feeds the slider and numeric input from the preset dropdown", async () => {
    render(<DecisionEngineTuningClient />);

    const input = (await screen.findByLabelText(/Exact value/)) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("45"));

    fireEvent.change(screen.getByLabelText("Value preset"), { target: { value: "default" } });
    expect(input.value).toBe("40");

    fireEvent.change(screen.getByLabelText("Value preset"), { target: { value: "baseline" } });
    expect(input.value).toBe("50");

    fireEvent.change(input, { target: { value: "47" } });
    expect((screen.getByLabelText("Value preset") as HTMLSelectElement).value).toBe("custom");
  });

  it("shows swing top predictions, frequent stop symbols and the full signals table", async () => {
    render(<DecisionEngineTuningClient />);
    fireEvent.click(screen.getByRole("tab", { name: "Swing" }));

    expect(await screen.findByText("TCS")).toBeInTheDocument();
    expect(await screen.findByTestId("frequent-stop-INFY")).toHaveTextContent("2");
    expect(await screen.findByText("HDFC")).toBeInTheDocument();
  });

  it("shows a retryable error for the analytics panel", async () => {
    let fail = true;
    installFetch((url) => {
      if (url.includes("/analytics")) {
        return fail
          ? { status: 502, body: { success: false, error: "Service unavailable" } }
          : data(dailyAnalytics);
      }
      return defaultRoutes(url);
    });

    render(<DecisionEngineTuningClient />);
    expect(await screen.findByText(/Could not load analytics/i)).toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));

    expect(await screen.findByTestId("card-totalRuns")).toHaveTextContent("12");
  });
});
