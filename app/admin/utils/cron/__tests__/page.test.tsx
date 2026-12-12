import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { useSession } from "next-auth/react";
import CronConfigPage from "../page";

jest.mock("next-auth/react", () => ({
  useSession: jest.fn(),
}));

const mockPush = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockUseSession = useSession as jest.Mock;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

const JOB = {
  id: "job-1",
  name: "Daily Stock Sync",
  description: "Sync stocks",
  taskType: "stock_sync",
  cronExpression: "0 6 * * *",
  isActive: true,
  lastRun: null,
  nextRun: null,
  runCount: 3,
  successCount: 2,
  failureCount: 1,
  config: null,
  createdAt: new Date().toISOString(),
};

beforeEach(() => {
  cleanup();
  mockPush.mockClear();
  mockUseSession.mockReturnValue({
    data: { user: { role: "admin" } },
    status: "authenticated",
  });
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe("CronConfigPage panels", () => {
  test("cron list failure leaves the daemon chip rendered with its own retry", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/admin/cron/daemon")) {
        return jsonResponse({
          running: true,
          registeredJobs: 5,
          daemonId: "daemon-1",
          lastHeartbeatAt: new Date().toISOString(),
          lastHeartbeatAgeMs: 1000,
        });
      }
      return jsonResponse({ error: "boom" }, 500);
    }) as unknown as typeof fetch;

    render(<CronConfigPage />);

    await waitFor(() => expect(screen.getByText("Scheduler running")).not.toBeNull());
    expect(screen.getByText("HTTP 500")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
  });

  test("daemon failure shows the unknown chip while the job list still renders", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/admin/cron/daemon")) {
        return jsonResponse({ error: "boom" }, 500);
      }
      return jsonResponse([JOB]);
    }) as unknown as typeof fetch;

    render(<CronConfigPage />);

    await waitFor(() => expect(screen.getByText("Daily Stock Sync")).not.toBeNull());
    expect(screen.getByText("Scheduler unknown")).not.toBeNull();
  });

  test("401 responses redirect to sign-in with expired=1 instead of a blank page", async () => {
    global.fetch = jest.fn(async () => jsonResponse({ error: "Unauthorized" }, 401)) as unknown as typeof fetch;

    render(<CronConfigPage />);

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/signin?expired=1"));
    expect(screen.getByText(/Login expired/)).not.toBeNull();
    expect(screen.getAllByText("Session expired (401)").length).toBe(2);
  });
});
