/**
 * Tests for withAuthDbTimeout — the bound around optional post-auth DB writes.
 * SWC needs `jest` as a global for jest.mock() hoisting.
 */

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

import {
  AUTH_DB_WRITE_TIMEOUT_MS,
  withAuthDbTimeout,
} from "@/lib/auth-db-timeout";

const logger = require("@/lib/logger").default as { warn: jest.Mock };

describe("withAuthDbTimeout", () => {
  beforeEach(() => jest.clearAllMocks());

  it("keeps the write result when the DB responds in time", async () => {
    await expect(withAuthDbTimeout("session", Promise.resolve("token"))).resolves.toBe("token");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("resolves undefined and warns when the DB write hangs", async () => {
    jest.useFakeTimers();
    try {
      const hanging = new Promise<string>(() => {});
      const result = withAuthDbTimeout("session", hanging);
      await jest.advanceTimersByTimeAsync(AUTH_DB_WRITE_TIMEOUT_MS);
      await expect(result).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ msg: "Auth: DB write timed out, continuing", phase: "session" }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("still propagates a DB failure to the caller's catch", async () => {
    await expect(withAuthDbTimeout("audit", Promise.reject(new Error("DB down")))).rejects.toThrow("DB down");
  });
});
