// app/portfolio/new/__tests__/page.test.tsx
// Regression: the page used a conditional useState after early returns, so a
// loading -> authenticated rerender threw "Rendered more hooks than during the
// previous render" (Spec 53 capture finding, 2026-12-12).

import { render, waitFor } from "@testing-library/react";
import CreatePortfolioPage from "../page";

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, refresh: mockRefresh }),
}));

const mockUseSession = jest.fn();
jest.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ hasPortfolio: false }),
  }) as unknown as typeof fetch;
});

test("rerenders from loading to authenticated without a hook-order crash", async () => {
  mockUseSession.mockReturnValue({ data: null, status: "loading" });
  const { rerender } = render(<CreatePortfolioPage />);

  mockUseSession.mockReturnValue({ data: { user: { id: "1" } }, status: "authenticated" });
  expect(() => rerender(<CreatePortfolioPage />)).not.toThrow();

  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith("/api/portfolio"));
});

test("redirects an unauthenticated visitor instead of rendering the form", async () => {
  mockUseSession.mockReturnValue({ data: null, status: "unauthenticated" });
  const { container } = render(<CreatePortfolioPage />);

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/signin"));
  expect(container).toBeEmptyDOMElement();
});
