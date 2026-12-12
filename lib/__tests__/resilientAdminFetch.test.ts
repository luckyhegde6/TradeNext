import { resilientAdminFetch } from "../admin/resilientFetch";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("resilientAdminFetch", () => {
  const realFetch = global.fetch;

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  test("returns ok with parsed data and a latency measurement", async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ value: 42 }));

    const result = await resilientAdminFetch<{ value: number }>("/api/x");

    expect(result.status).toBe("ok");
    expect(result.data).toEqual({ value: 42 });
    expect(result.error).toBeUndefined();
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  test("aborts on timeout and never throws", async () => {
    global.fetch = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const signal = init.signal as AbortSignal;
        signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    });

    const result = await resilientAdminFetch("/api/slow", { timeoutMs: 10 });

    expect(result.status).toBe("error");
    expect(result.data).toBeNull();
    expect(result.error).toMatch(/timed out/i);
  });

  test("retries a failed GET once", async () => {
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    global.fetch = fetchMock;

    const result = await resilientAdminFetch("/api/x");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("ok");
  });

  test("does not retry a failed POST", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error("network down"));
    global.fetch = fetchMock;

    const result = await resilientAdminFetch("/api/x", { method: "POST", body: { a: 1 } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("error");
  });

  test("surfaces 401 as unavailable with authExpired", async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: "nope" }, 401));

    const result = await resilientAdminFetch("/api/x");

    expect(result.status).toBe("unavailable");
    expect(result.authExpired).toBe(true);
    expect(result.data).toBeNull();
  });

  test("sanitizes non-2xx responses to HTTP <n> without the upstream body", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse({ error: "stack trace: secret sql" }, 500));

    const result = await resilientAdminFetch("/api/x");

    expect(result.status).toBe("error");
    expect(result.error).toBe("HTTP 500");
    expect(result.error).not.toMatch(/secret|stack/i);
  });

  test("returns error when the schema validation fails", async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ value: "bad" }));
    const schema = {
      safeParse: () => ({ success: false as const, error: "expected number" }),
    };

    const result = await resilientAdminFetch<{ value: number }>("/api/x", { schema });

    expect(result.status).toBe("error");
    expect(result.data).toBeNull();
  });

  test("returns error instead of throwing on malformed JSON", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    } as unknown as Response);

    const result = await resilientAdminFetch("/api/x");

    expect(result.status).toBe("error");
    expect(result.data).toBeNull();
  });

  test("never throws when fetch rejects with a non-Error value", async () => {
    global.fetch = jest.fn().mockRejectedValue("boom");

    await expect(resilientAdminFetch("/api/x", { retries: 0 })).resolves.toMatchObject({
      status: "error",
      data: null,
    });
  });
});
