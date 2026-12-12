// Spec 51 §10.1: one failed admin source must not blank the other panel.
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { useSession } from "next-auth/react";
import TasksPage from "../page";

jest.mock("next-auth/react", () => ({
  useSession: jest.fn(),
}));

const mockPush = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(),
}));

const mockUseSession = useSession as jest.Mock;

const cronJob = {
  id: "cj1",
  name: "Daily Sync",
  taskType: "stock_sync",
  cronExpression: "30 4 * * 1-5",
  isActive: true,
  lastRun: null,
  nextRun: null,
  runCount: 3,
  successCount: 3,
  failureCount: 0,
};

function mockFetch(workers: "ok" | "reject", cron: "ok" | "reject") {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/admin/workers?")) {
      if (workers === "reject") throw new Error("network down");
      return { ok: true, status: 200, json: async () => ({ tasks: [], taskStats: { stats: {} } }) } as Response;
    }
    if (url === "/api/admin/cron") {
      if (cron === "reject") throw new Error("network down");
      return { ok: true, status: 200, json: async () => [cronJob] } as Response;
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  mockPush.mockClear();
  mockUseSession.mockReturnValue({ data: { user: { role: "admin" } }, status: "authenticated" });
});

test("workers fetch failure keeps the cron panel rendered with an error + retry", async () => {
  mockFetch("reject", "ok");
  render(<TasksPage />);

  await waitFor(() => expect(screen.getByText(/Configured Cron Jobs/)).toBeTruthy());
  await waitFor(() => expect(screen.getByText("Daily Sync")).toBeTruthy());

  await waitFor(() => expect(screen.getByText("Network error")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("cron fetch failure keeps the tasks panel rendered", async () => {
  mockFetch("ok", "reject");
  render(<TasksPage />);

  await waitFor(() => expect(screen.getByText("Create First Task")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("Network error")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("401 from the workers API redirects to sign-in with expired=1", async () => {
  global.fetch = jest.fn(
    async () => ({ ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) }) as Response,
  ) as unknown as typeof fetch;

  render(<TasksPage />);

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/signin?expired=1"));
  expect(screen.getByText(/Login expired/)).toBeTruthy();
});
