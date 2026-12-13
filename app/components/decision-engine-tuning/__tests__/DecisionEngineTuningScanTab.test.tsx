import { fireEvent, render, screen } from "@testing-library/react";
import DecisionEngineTuningClient from "../DecisionEngineTuningClient";

// Spec 56: the Scan Workflow tab is wired into the Decision Engine page.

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

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/scan-workflow")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { engines: [], generatedAt: "2026-12-14T09:45:00.000Z" },
        }),
      });
    }
    if (url.includes("/api/admin/decision-engine-tuning/config")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { version: 0, paramSetId: null, scope: "daily", featureFlag: "disabled", params: [] },
        }),
      });
    }
    if (url.includes("/analytics")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            scope: "daily",
            cards: [],
            series: [],
            seriesKind: "daily-transitions",
            attribution: "aggregate",
            status: "insufficient-data",
          },
        }),
      });
    }
    return Promise.resolve({
      ok: false,
      status: 404,
      json: async () => ({ success: false, error: "not found" }),
    });
  });
});

describe("DecisionEngineTuningClient scan tab", () => {
  it("adds a Scan Workflow tab that renders the scan section", async () => {
    render(<DecisionEngineTuningClient />);

    const tab = screen.getByRole("tab", { name: "Scan Workflow" });
    fireEvent.click(tab);

    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("No decision engines configured.")).toBeInTheDocument();
    expect(
      mockFetch.mock.calls.some(([u]) => String(u).includes("/scan-workflow")),
    ).toBe(true);
  });
});
