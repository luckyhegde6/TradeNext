// lib/services/chartinkSession.ts
// Shared Chartink CSRF session: a 10-minute XSRF-TOKEN / ci_session cookie jar
// plus a fetch wrapper that attaches it to every Chartink request.
//
// Chartink's /screener/ and /backtest/ POST endpoints reject requests without
// the cookie pair (HTTP 419). A plain GET of /screener/ sets both cookies; no
// login is required.

import logger from "@/lib/logger";

const CHARTINK_SCREENER_URL = "https://chartink.com/screener/";

/** CSRF cookie lifetime: 10 minutes. */
const COOKIE_TTL_MS = 10 * 60 * 1000;
/** Cap for a 429 Retry-After wait. */
const RETRY_AFTER_CAP_MS = 5_000;
/** Fallback 429 wait when Retry-After is absent/unparseable. */
const RETRY_AFTER_DEFAULT_MS = 2_000;

/** Browser-like headers for the cookie-priming GET. */
const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  Referer: "https://chartink.com/screener",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

interface ChartinkCookie {
  /** Cookie header value, e.g. "XSRF-TOKEN=...; ci_session=...". */
  cookie: string;
  /** URL-decoded XSRF token for the X-XSRF-TOKEN header. */
  xsrfToken: string;
  expiresAt: number;
}

let chartinkCookie: ChartinkCookie | null = null;
/** Single-flight guard so concurrent callers share one priming GET. */
let inflightCookie: Promise<ChartinkCookie> | null = null;

/** Clear the cached CSRF cookie (used by tests). */
export function resetChartinkCookieCache(): void {
  chartinkCookie = null;
  inflightCookie = null;
}

/** All Set-Cookie pairs from a response (undici getSetCookie, else header). */
function collectSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const pairs = headers.getSetCookie?.() ?? [];
  if (pairs.length > 0) return pairs;
  const raw = response.headers.get("set-cookie");
  // Split on commas that start a new cookie; the comma inside `Expires=Wed, 09 ...`
  // is followed by a date, not `name=`, so it is not split.
  return raw ? raw.split(/,(?=\s*[A-Za-z0-9_-]+=)/) : [];
}

async function fetchChartinkCookie(): Promise<ChartinkCookie> {
  const response = await fetch(CHARTINK_SCREENER_URL, {
    method: "GET",
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(15_000),
  });

  const jar = new Map<string, string>();
  for (const pair of collectSetCookies(response)) {
    const [nameValue] = pair.split(";");
    const eq = nameValue?.indexOf("=") ?? -1;
    if (eq <= 0) continue;
    const name = nameValue.slice(0, eq).trim();
    if (name === "XSRF-TOKEN" || name === "ci_session") {
      jar.set(name, nameValue.slice(eq + 1).trim());
    }
  }

  const xsrf = jar.get("XSRF-TOKEN");
  if (!xsrf) {
    throw new Error(
      `Chartink screener did not return an XSRF-TOKEN cookie (HTTP ${response.status})`,
    );
  }

  let xsrfToken = xsrf;
  try {
    xsrfToken = decodeURIComponent(xsrf);
  } catch {
    // keep the raw token when it is not valid percent-encoding
  }

  chartinkCookie = {
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    xsrfToken,
    expiresAt: Date.now() + COOKIE_TTL_MS,
  };
  logger.debug({ msg: "Chartink CSRF cookie refreshed" });
  return chartinkCookie;
}

function getChartinkCookie(forceRefresh = false): Promise<ChartinkCookie> {
  if (!forceRefresh) {
    if (chartinkCookie && chartinkCookie.expiresAt > Date.now()) {
      return Promise.resolve(chartinkCookie);
    }
    if (inflightCookie) return inflightCookie;
  }

  const pending = fetchChartinkCookie();
  inflightCookie = pending;
  return pending.finally(() => {
    if (inflightCookie === pending) inflightCookie = null;
  });
}

/** Retry-After (seconds or HTTP date) in ms, capped, with a 2s default. */
function parseRetryAfter(header: string | null | undefined): number {
  if (!header) return RETRY_AFTER_DEFAULT_MS;

  const seconds = Number(header);
  if (Number.isFinite(seconds)) {
    return Math.min(Math.max(seconds, 0) * 1000, RETRY_AFTER_CAP_MS);
  }

  const at = Date.parse(header);
  if (Number.isNaN(at)) return RETRY_AFTER_DEFAULT_MS;
  return Math.min(Math.max(at - Date.now(), 0), RETRY_AFTER_CAP_MS);
}

export interface ChartinkFetchOptions {
  /** Injectable delay for tests (default: setTimeout). */
  delay?: (ms: number) => Promise<void>;
}

/**
 * fetch() for Chartink endpoints: attaches the CSRF cookie + token, refreshes
 * it once on 419/403, and waits once on 429 (Retry-After). Never loops: the
 * retried response is returned as-is for the caller's existing error handling.
 */
export async function chartinkFetch(
  url: string,
  init: RequestInit = {},
  options: ChartinkFetchOptions = {},
): Promise<Response> {
  const delay =
    options.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const send = async (forceCookieRefresh: boolean): Promise<Response> => {
    const csrf = await getChartinkCookie(forceCookieRefresh);
    return fetch(url, {
      ...init,
      headers: {
        ...((init.headers as Record<string, string> | undefined) ?? {}),
        Cookie: csrf.cookie,
        "X-XSRF-TOKEN": csrf.xsrfToken,
      },
    });
  };

  let response = await send(false);

  if (response.status === 419 || response.status === 403) {
    logger.warn({ msg: "Chartink CSRF rejected; refreshing cookie", status: response.status });
    response = await send(true);
  } else if (response.status === 429) {
    const waitMs = parseRetryAfter(response.headers?.get?.("retry-after"));
    logger.warn({ msg: "Chartink rate limited; retrying", status: 429, waitMs });
    await delay(waitMs);
    response = await send(false);
  }

  return response;
}
