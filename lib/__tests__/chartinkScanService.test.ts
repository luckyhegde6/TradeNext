/**
 * Tests for lib/services/chartinkScanService.ts CSRF handling.
 *
 * Chartink's /screener/process rejects POSTs without the XSRF-TOKEN +
 * ci_session cookie pair from /screener/ (HTTP 419). The service keeps a
 * 10-minute module-level cookie jar, sends Cookie + X-XSRF-TOKEN, and on
 * 419/403 refreshes once and retries exactly once.
 *
 * fetch is mocked globally; no live network is used.
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"`.
 * SWC (used by next/jest) requires `jest` to be the global variable
 * for `jest.mock()` hoisting to work correctly.
 */

// ─── Mocks (MUST be before any imports — SWC hoists jest.mock) ─────────

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock };
});

jest.mock("@/lib/cache", () => ({
  __esModule: true,
  staticCache: { get: jest.fn(() => null), set: jest.fn() },
}));

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  fetchChartinkScan,
  resetChartinkCookieCache,
} from "@/lib/services/chartinkScanService";
import type { ChartinkTemplate } from "@/lib/services/chartinkTemplates";

// ─── Helpers ─────────────────────────────────────────────────────────────

const SCREENER_URL = "https://chartink.com/screener/";
const PROCESS_URL = "https://chartink.com/screener/process";

const template: ChartinkTemplate = {
  id: "tpl-test",
  name: "Test Scan",
  categoryId: "swing",
  scanClause: "close > 100",
  columnClause: "close, percent-change, volume",
};

interface FakeResponseInit {
  status?: number;
  json?: unknown;
  setCookies?: string[];
  /** Simulate a runtime without Headers.getSetCookie (parse set-cookie header). */
  useFallbackHeader?: boolean;
}

function makeResponse({
  status = 200,
  json = {},
  setCookies = [],
  useFallbackHeader = false,
}: FakeResponseInit): Response {
  const headers = {
    getSetCookie: useFallbackHeader ? undefined : () => setCookies,
    get: (name: string) =>
      name.toLowerCase() === "set-cookie" && setCookies.length > 0
        ? setCookies.join(", ")
        : null,
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    json: async () => json,
  } as unknown as Response;
}

function cookieResponse(token: string, fallback = false): Response {
  return makeResponse({
    setCookies: [`XSRF-TOKEN=${token}; Path=/; HttpOnly`, "ci_session=sess-1; Path=/; HttpOnly"],
    useFallbackHeader: fallback,
  });
}

const scanJson = {
  draw: 1,
  recordsTotal: 1,
  recordsFiltered: 1,
  data: [
    {
      nsecode: "TCS",
      name: "Tata Consultancy",
      "scan-column-default-close": 3900,
      "scan-column-default-percent-change": 1.2,
      "scan-column-default-volume": 1000,
    },
  ],
};

function installFetch(handler: (url: string, init?: RequestInit) => Response) {
  const mock = jest.fn((url: string, init?: RequestInit) =>
    Promise.resolve(handler(url, init)),
  );
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

function callsTo(mock: jest.Mock, url: string): Array<[string, RequestInit?]> {
  return mock.mock.calls.filter(([u]) => u === url) as Array<[string, RequestInit?]>;
}

function headersOf(init?: RequestInit): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

// ─── Tests ───────────────────────────────────────────────────────────────

describe("chartinkScanService CSRF", () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    resetChartinkCookieCache();
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  test("success path sends Cookie and decoded X-XSRF-TOKEN", async () => {
    const mock = installFetch((url) => {
      if (url === SCREENER_URL) return cookieResponse("abc%3D%3D");
      return makeResponse({ json: scanJson });
    });

    const result = await fetchChartinkScan(template);

    expect(result.stocks).toHaveLength(1);
    expect(result.stocks[0].symbol).toBe("TCS");
    expect(callsTo(mock, SCREENER_URL)).toHaveLength(1);

    const posts = callsTo(mock, PROCESS_URL);
    expect(posts).toHaveLength(1);
    const headers = headersOf(posts[0][1]);
    expect(headers.Cookie).toBe("XSRF-TOKEN=abc%3D%3D; ci_session=sess-1");
    expect(headers["X-XSRF-TOKEN"]).toBe("abc==");
  });

  test("419 refreshes the cookie once and retries once", async () => {
    let getCount = 0;
    let postCount = 0;
    const mock = installFetch((url) => {
      if (url === SCREENER_URL) {
        getCount += 1;
        // Second GET exercises the set-cookie header fallback.
        return getCount === 1 ? cookieResponse("first") : cookieResponse("second", true);
      }
      postCount += 1;
      return postCount === 1
        ? makeResponse({ status: 419 })
        : makeResponse({ json: scanJson });
    });

    const result = await fetchChartinkScan(template);

    expect(result.stocks[0].symbol).toBe("TCS");
    expect(callsTo(mock, SCREENER_URL)).toHaveLength(2);
    const posts = callsTo(mock, PROCESS_URL);
    expect(posts).toHaveLength(2);
    expect(headersOf(posts[1][1])["X-XSRF-TOKEN"]).toBe("second");
  });

  test("double 419 throws the existing error (no loop)", async () => {
    const mock = installFetch((url) =>
      url === SCREENER_URL ? cookieResponse("token") : makeResponse({ status: 419 }),
    );

    await expect(fetchChartinkScan(template)).rejects.toThrow("Chartink scan HTTP 419");

    expect(callsTo(mock, SCREENER_URL)).toHaveLength(2);
    expect(callsTo(mock, PROCESS_URL)).toHaveLength(2);
  });

  test("cookie is reused within TTL (only one GET across scans)", async () => {
    const mock = installFetch((url) =>
      url === SCREENER_URL ? cookieResponse("token") : makeResponse({ json: scanJson }),
    );

    await fetchChartinkScan(template, { forceRefresh: true });
    await fetchChartinkScan(template, { forceRefresh: true });

    expect(callsTo(mock, SCREENER_URL)).toHaveLength(1);
    expect(callsTo(mock, PROCESS_URL)).toHaveLength(2);
  });
});
