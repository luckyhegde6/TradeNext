/**
 * Tests for lib/services/chartinkSession.ts.
 *
 * Covers the shared CSRF cookie jar (prime once, reuse within TTL), the
 * one-shot retry on 419/403 (refresh) and 429 (Retry-After), the no-loop
 * guarantee, and that cookie values are never logged.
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

// ─── Imports ──────────────────────────────────────────────────────────────

import { chartinkFetch, resetChartinkCookieCache } from "@/lib/services/chartinkSession";

// ─── Helpers ─────────────────────────────────────────────────────────────

const SCREENER_URL = "https://chartink.com/screener/";
const PROCESS_URL = "https://chartink.com/screener/process";
const INIT: RequestInit = {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}",
};

interface FakeResponseInit {
  status?: number;
  json?: unknown;
  setCookies?: string[];
  retryAfter?: string;
  /** Simulate a runtime without Headers.getSetCookie (parse set-cookie header). */
  useFallbackHeader?: boolean;
}

function makeResponse({
  status = 200,
  json = {},
  setCookies = [],
  retryAfter,
  useFallbackHeader = false,
}: FakeResponseInit = {}): Response {
  const headers = {
    getSetCookie: useFallbackHeader ? undefined : () => setCookies,
    get: (name: string) => {
      const key = name.toLowerCase();
      if (key === "set-cookie" && setCookies.length > 0) return setCookies.join(", ");
      if (key === "retry-after" && retryAfter !== undefined) return retryAfter;
      return null;
    },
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

function installFetch(handler: (url: string) => Response) {
  const mock = jest.fn((url: string) => Promise.resolve(handler(url)));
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

describe("chartinkFetch", () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    resetChartinkCookieCache();
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  test("primes the cookie once and reuses it across calls", async () => {
    const mock = installFetch((url) =>
      url === SCREENER_URL ? cookieResponse("abc%3D%3D") : makeResponse(),
    );

    await chartinkFetch(PROCESS_URL, INIT);
    await chartinkFetch(PROCESS_URL, INIT);

    expect(callsTo(mock, SCREENER_URL)).toHaveLength(1);
    const posts = callsTo(mock, PROCESS_URL);
    expect(posts).toHaveLength(2);
    for (const [, init] of posts) {
      expect(headersOf(init).Cookie).toBe("XSRF-TOKEN=abc%3D%3D; ci_session=sess-1");
      expect(headersOf(init)["X-XSRF-TOKEN"]).toBe("abc==");
    }
  });

  test("concurrent calls share one priming GET", async () => {
    const mock = installFetch((url) =>
      url === SCREENER_URL ? cookieResponse("token") : makeResponse(),
    );

    await Promise.all([chartinkFetch(PROCESS_URL, INIT), chartinkFetch(PROCESS_URL, INIT)]);

    expect(callsTo(mock, SCREENER_URL)).toHaveLength(1);
    expect(callsTo(mock, PROCESS_URL)).toHaveLength(2);
  });

  test("419 refreshes the cookie once and retries once", async () => {
    let getCount = 0;
    let postCount = 0;
    const mock = installFetch((url) => {
      if (url === SCREENER_URL) {
        getCount += 1;
        // Second GET also exercises the set-cookie header fallback.
        return getCount === 1 ? cookieResponse("first") : cookieResponse("second", true);
      }
      postCount += 1;
      return postCount === 1 ? makeResponse({ status: 419 }) : makeResponse();
    });

    const response = await chartinkFetch(PROCESS_URL, INIT);

    expect(response.status).toBe(200);
    expect(callsTo(mock, SCREENER_URL)).toHaveLength(2);
    const posts = callsTo(mock, PROCESS_URL);
    expect(posts).toHaveLength(2);
    expect(headersOf(posts[1][1])["X-XSRF-TOKEN"]).toBe("second");
  });

  test("429 with Retry-After seconds waits that long and retries once", async () => {
    const delay = jest.fn(async (_ms: number) => {});
    let postCount = 0;
    const mock = installFetch((url) => {
      if (url === SCREENER_URL) return cookieResponse("token");
      postCount += 1;
      return postCount === 1
        ? makeResponse({ status: 429, retryAfter: "1" })
        : makeResponse();
    });

    const response = await chartinkFetch(PROCESS_URL, INIT, { delay });

    expect(response.status).toBe(200);
    expect(delay).toHaveBeenCalledTimes(1);
    expect(delay).toHaveBeenCalledWith(1000);
    expect(callsTo(mock, PROCESS_URL)).toHaveLength(2);
  });

  test("429 with an HTTP-date Retry-After is capped at 5s", async () => {
    const delay = jest.fn(async (_ms: number) => {});
    let postCount = 0;
    installFetch((url) => {
      if (url === SCREENER_URL) return cookieResponse("token");
      postCount += 1;
      return postCount === 1
        ? makeResponse({ status: 429, retryAfter: new Date(Date.now() + 60_000).toUTCString() })
        : makeResponse();
    });

    await chartinkFetch(PROCESS_URL, INIT, { delay });

    expect(delay).toHaveBeenCalledWith(5000);
  });

  test("429 without Retry-After defaults to 2s", async () => {
    const delay = jest.fn(async (_ms: number) => {});
    let postCount = 0;
    installFetch((url) => {
      if (url === SCREENER_URL) return cookieResponse("token");
      postCount += 1;
      return postCount === 1 ? makeResponse({ status: 429 }) : makeResponse();
    });

    await chartinkFetch(PROCESS_URL, INIT, { delay });

    expect(delay).toHaveBeenCalledWith(2000);
  });

  test("double 419 stops after one retry", async () => {
    const mock = installFetch((url) =>
      url === SCREENER_URL ? cookieResponse("token") : makeResponse({ status: 419 }),
    );

    const response = await chartinkFetch(PROCESS_URL, INIT);

    expect(response.status).toBe(419);
    expect(callsTo(mock, SCREENER_URL)).toHaveLength(2);
    expect(callsTo(mock, PROCESS_URL)).toHaveLength(2);
  });

  test("double 429 stops after one retry", async () => {
    const delay = jest.fn(async (_ms: number) => {});
    const mock = installFetch((url) =>
      url === SCREENER_URL
        ? cookieResponse("token")
        : makeResponse({ status: 429, retryAfter: "0" }),
    );

    const response = await chartinkFetch(PROCESS_URL, INIT, { delay });

    expect(response.status).toBe(429);
    expect(delay).toHaveBeenCalledTimes(1);
    expect(callsTo(mock, PROCESS_URL)).toHaveLength(2);
  });

  test("never logs cookie values", async () => {
    const loggerMock = (
      require("@/lib/logger") as { default: { warn: jest.Mock } }
    ).default;
    let postCount = 0;
    installFetch((url) => {
      if (url === SCREENER_URL) return cookieResponse("SECRET-TOKEN-VALUE");
      postCount += 1;
      return postCount === 1 ? makeResponse({ status: 419 }) : makeResponse();
    });

    await chartinkFetch(PROCESS_URL, INIT);

    const logged = JSON.stringify(loggerMock.warn.mock.calls);
    expect(logged).not.toContain("SECRET-TOKEN-VALUE");
    expect(logged).not.toContain("ci_session");
    expect(logged).toContain("419");
  });
});
