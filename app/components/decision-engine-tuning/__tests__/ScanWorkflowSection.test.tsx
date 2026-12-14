import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ScanWorkflowSection from "../ScanWorkflowSection";

// Spec 56: dropdown-driven scan workflow, selection, prediction preview and
// the confirmed publish path. Fetch is mocked; no Chartink/DB call in jsdom.

const mockFetch = global.fetch as jest.Mock;

type Route = { status?: number; body: unknown };

function installFetch(routes: (url: string, init?: RequestInit) => Route | null) {
  mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes(String(input), init);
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

const swingEngine = {
  id: "decision-engines.swing-buy",
  name: "ENGINE_SWING_BUY",
  url: "https://chartink.com/screener/engine-swing-buy",
  hasClause: true,
  marketGuard: { windowLabel: "09:30–10:00 or 15:00–15:30 IST", allowedNow: true, reason: null },
  recentRuns: [
    {
      id: "run-1",
      status: "completed",
      startedAt: "2026-12-14T09:45:00.000Z",
      finishedAt: "2026-12-14T09:46:00.000Z",
      counts: { screeners: 1, rows: 2 },
      error: null,
    },
  ],
};

const shortEngine = {
  id: "decision-engines.intraday-short",
  name: "ENGINE_INTRADAY_SHORT",
  url: "https://chartink.com/screener/engine-intraday-short",
  hasClause: true,
  marketGuard: {
    windowLabel: "09:30–11:30 IST",
    allowedNow: false,
    reason: "Outside the ENGINE_INTRADAY_SHORT scan window (09:30–11:30 IST); it is 15:15 IST.",
  },
  recentRuns: [],
};

const workflow = {
  engines: [swingEngine, shortEngine],
  generatedAt: "2026-12-14T09:45:00.000Z",
};

const runDetail = {
  run: {
    id: "run-1",
    status: "completed",
    startedAt: "2026-12-14T09:45:00.000Z",
    finishedAt: "2026-12-14T09:46:00.000Z",
    counts: { screeners: 1, rows: 2 },
    error: null,
  },
  results: [
    {
      id: "res-1",
      screenerId: "decision-engines.swing-buy",
      symbol: "TCS",
      name: "Tata Consultancy",
      close: 4100.5,
      changePercent: 1.25,
      volume: 1200,
      capturedAt: "2026-12-14T09:45:00.000Z",
      prediction: null,
      publishedAt: null,
    },
    {
      id: "res-2",
      screenerId: "decision-engines.swing-buy",
      symbol: "NOPRICE",
      name: null,
      close: null,
      changePercent: null,
      volume: null,
      capturedAt: "2026-12-14T09:45:00.000Z",
      prediction: null,
      publishedAt: null,
    },
  ],
  total: 2,
  limit: 500,
};

const READY_PREDICTION = {
  status: "ready",
  recommendation: "BUY",
  targetPrice: 4300,
  stopLoss: 3900,
  confidence: 55.126,
  analysisMode: "Prediction Targets",
  price: 4100.5,
};

beforeEach(() => {
  mockFetch.mockReset();
});

describe("ScanWorkflowSection", () => {
  it("renders the engine dropdown and loads the selected engine's latest run", async () => {
    installFetch((url) => {
      if (url.includes("?engine=decision-engines.swing-buy")) return data(runDetail);
      if (url.includes("/scan-workflow")) return data(workflow);
      return null;
    });

    render(<ScanWorkflowSection />);

    const select = await screen.findByLabelText("Engine");
    expect(within(select).getByRole("option", { name: "ENGINE_SWING_BUY" })).toBeInTheDocument();
    expect(within(select).getByRole("option", { name: "ENGINE_INTRADAY_SHORT" })).toBeInTheDocument();
    expect(screen.getByText("Window open")).toBeInTheDocument();
    expect(await screen.findByText("TCS")).toBeInTheDocument();
    expect(screen.getByText("₹4,100.50")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Chart" })[0]).toHaveAttribute(
      "href",
      "/company/TCS",
    );
  });

  it("switch engine reloads that engine's run", async () => {
    installFetch((url) => {
      if (url.includes("?engine=decision-engines.intraday-short")) return data(null);
      if (url.includes("?engine=decision-engines.swing-buy")) return data(runDetail);
      if (url.includes("/scan-workflow")) return data(workflow);
      return null;
    });

    render(<ScanWorkflowSection />);
    const select = await screen.findByLabelText("Engine");
    await screen.findByText("TCS");

    fireEvent.change(select, { target: { value: "decision-engines.intraday-short" } });

    expect(
      await screen.findByText("No runs recorded for this engine yet. Run it to create one."),
    ).toBeInTheDocument();
    expect(screen.getByText("Window closed")).toBeInTheDocument();
  });

  it("shows an empty state when no engine is configured", async () => {
    installFetch(() => data({ engines: [], generatedAt: "2026-12-14T09:45:00.000Z" }));
    render(<ScanWorkflowSection />);
    expect(await screen.findByText("No decision engines configured.")).toBeInTheDocument();
  });

  it("shows a retryable error for the workflow panel", async () => {
    let fail = true;
    installFetch((url) => {
      if (url.includes("?engine=")) return data(runDetail);
      return fail ? { status: 502, body: { success: false, error: "Service unavailable" } } : data(workflow);
    });
    render(<ScanWorkflowSection />);

    expect(await screen.findByText(/Could not load scan workflow/i)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Engine")).toBeInTheDocument();
  });

  it("shows a retryable error for the run panel", async () => {
    let fail = true;
    installFetch((url) => {
      if (url.includes("?engine=")) {
        return fail ? { status: 502, body: { success: false, error: "Run read failed" } } : data(runDetail);
      }
      if (url.includes("/scan-workflow")) return data(workflow);
      return null;
    });
    render(<ScanWorkflowSection />);

    expect(await screen.findByText(/Could not load run details/i)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("TCS")).toBeInTheDocument();
  });

  it("runs the selected engine and renders the outcome", async () => {
    installFetch((url, init) => {
      if (url.includes("/scan-workflow") && init?.method === "POST") {
        return {
          body: {
            success: true,
            data: {
              startedAt: "2026-12-14T09:45:00.000Z",
              outcomes: [
                {
                  engineId: "decision-engines.swing-buy",
                  name: "ENGINE_SWING_BUY",
                  status: "completed",
                  runId: "run-2",
                  count: 2,
                  source: "chartink_live",
                  symbols: [],
                  error: null,
                  warning: null,
                },
              ],
            },
          },
        };
      }
      if (url.includes("?engine=")) return data(runDetail);
      if (url.includes("/scan-workflow")) return data(workflow);
      return null;
    });

    render(<ScanWorkflowSection />);
    await screen.findByLabelText("Engine");
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));

    expect(await screen.findByText(/Completed · 2 picks/)).toBeInTheDocument();
    const postCall = mockFetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(postCall![1].body)).toEqual({
      action: "run",
      engineIds: ["decision-engines.swing-buy"],
    });
  });

  it("selects rows, generates targets and shows the target/stop/confidence preview", async () => {
    installFetch((url, init) => {
      if (url.includes("/scan-workflow") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.action === "predict") {
          return {
            body: {
              success: true,
              data: {
                runId: "run-1",
                outcomes: [{ symbol: "TCS", ...READY_PREDICTION }],
              },
            },
          };
        }
      }
      if (url.includes("?engine=")) return data(runDetail);
      if (url.includes("/scan-workflow")) return data(workflow);
      return null;
    });

    render(<ScanWorkflowSection />);
    await screen.findByText("TCS");

    // Rows without a usable price cannot be selected.
    expect(screen.getByLabelText("Select NOPRICE")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Select TCS"));
    fireEvent.click(screen.getByRole("button", { name: "Generate targets (1)" }));

    const preview = await screen.findByLabelText("Prediction preview");
    expect(within(preview).getByText("ready")).toBeInTheDocument();
    expect(within(preview).getByText("target ₹4,300.00")).toBeInTheDocument();
    expect(within(preview).getByText("stop ₹3,900.00")).toBeInTheDocument();
    // One decimal: a raw float like 55.126 must never reach the UI.
    expect(within(preview).getByText("confidence 55.1%")).toBeInTheDocument();

    const postCall = mockFetch.mock.calls.find(
      ([, init]) => init?.method === "POST" && JSON.parse(String(init.body)).action === "predict",
    );
    expect(JSON.parse(postCall![1].body)).toEqual({
      action: "predict",
      runId: "run-1",
      symbols: ["TCS"],
    });
  });

  it("publishes only after a confirmation with a required reason", async () => {
    const predictedDetail = {
      ...runDetail,
      results: [{ ...runDetail.results[0], prediction: READY_PREDICTION }],
    };
    installFetch((url, init) => {
      if (url.includes("/scan-workflow") && init?.method === "POST") {
        return {
          body: {
            success: true,
            data: {
              runId: "daily-1",
              telegramSent: 2,
              outcomes: [
                { symbol: "TCS", status: "published", message: "Published", recommendationId: "rec-1" },
              ],
            },
          },
        };
      }
      if (url.includes("?engine=")) return data(predictedDetail);
      if (url.includes("/scan-workflow")) return data(workflow);
      return null;
    });

    render(<ScanWorkflowSection />);
    await screen.findByText("TCS");
    fireEvent.click(screen.getByLabelText("Select TCS"));
    fireEvent.click(screen.getByRole("button", { name: /^Publish \(/ }));

    const dialog = screen.getByRole("dialog", { name: "Confirm publish" });
    const confirm = within(dialog).getByRole("button", { name: "Confirm publish" });
    expect(confirm).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), {
      target: { value: "Strong setup" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    expect(await screen.findByText(/Telegram sent 2/)).toBeInTheDocument();

    const postCall = mockFetch.mock.calls.find(
      ([, init]) => init?.method === "POST" && JSON.parse(String(init.body)).action === "publish",
    );
    expect(JSON.parse(postCall![1].body)).toEqual({
      action: "publish",
      runId: "run-1",
      symbols: ["TCS"],
      reason: "Strong setup",
      confirm: true,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
