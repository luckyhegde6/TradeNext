export type FetchStatus = "ok" | "error" | "unavailable";

export interface ResilientResult<T> {
  data: T | null;
  status: FetchStatus;
  error?: string;
  authExpired?: boolean;
  latencyMs: number;
}

interface SchemaLike<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false; error: unknown };
}

interface ResilientOptions<T> {
  schema?: SchemaLike<T>;
  timeoutMs?: number;
  retries?: number;
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const RETRY_BACKOFF_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function attempt<T>(
  url: string,
  opts: ResilientOptions<T>,
  method: string,
  timeoutMs: number,
): Promise<ResilientResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let timedOut = false;
  const onAbort = () => {
    timedOut = true;
  };
  controller.signal.addEventListener("abort", onAbort);

  try {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers["content-type"] = "application/json";

    const res = await fetch(url, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });

    if (res.status === 401 || res.status === 403) {
      return { data: null, status: "unavailable", authExpired: true, error: `HTTP ${res.status}`, latencyMs: 0 };
    }
    if (!res.ok) {
      return { data: null, status: "error", error: `HTTP ${res.status}`, latencyMs: 0 };
    }

    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      return { data: null, status: "error", error: "Invalid response", latencyMs: 0 };
    }

    if (opts.schema) {
      const check = opts.schema.safeParse(parsed);
      if (!check.success) {
        return { data: null, status: "error", error: "Unexpected response shape", latencyMs: 0 };
      }
      return { data: check.data, status: "ok", latencyMs: 0 };
    }

    return { data: parsed as T, status: "ok", latencyMs: 0 };
  } catch {
    return {
      data: null,
      status: "error",
      error: timedOut ? `Request timed out after ${timeoutMs}ms` : "Network error",
      latencyMs: 0,
    };
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
  }
}

export async function resilientAdminFetch<T>(
  url: string,
  opts: ResilientOptions<T> = {},
): Promise<ResilientResult<T>> {
  const start = Date.now();
  const method = opts.method ?? "GET";
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = method === "GET" ? Math.max(0, opts.retries ?? 1) : 0;

  let last: ResilientResult<T> = { data: null, status: "error", error: "Network error", latencyMs: 0 };
  for (let i = 0; i <= retries; i++) {
    last = await attempt<T>(url, opts, method, timeoutMs);
    // Only network/timeout failures retry; HTTP, parse and schema errors are final.
    const retryable =
      last.status === "error" &&
      (last.error === "Network error" || last.error?.startsWith("Request timed out") === true);
    if (!retryable || i === retries) break;
    await sleep(RETRY_BACKOFF_MS * (i + 1));
  }

  return { ...last, latencyMs: Date.now() - start };
}
