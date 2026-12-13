// lib/__tests__/decision-engine-tuning-runtime.test.ts
// Spec 54 T2: in-memory runtime snapshot, TTL, single in-flight refresh,
// fail-safe defaults, per-scope isolation.

jest.mock("@/lib/services/decision-engine-tuning/persistence", () => ({
  isTuningEnabled: jest.fn(),
  readTuningConfig: jest.fn(),
}));

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import logger from "@/lib/logger";
import {
  isTuningEnabled,
  readTuningConfig,
} from "@/lib/services/decision-engine-tuning/persistence";
import {
  __resetRuntimeConfigForTests,
  getRuntimeParam,
  refreshRuntimeSnapshot,
  RUNTIME_TTL_MS,
} from "@/lib/services/decision-engine-tuning/runtimeConfig";
import type { TuningConfig } from "@/lib/services/decision-engine-tuning/types";

const flag = isTuningEnabled as jest.Mock;
const read = readTuningConfig as jest.Mock;

function stored(min: number): TuningConfig {
  return {
    currentParamSetId: "ps-1",
    paramSets: {},
    version: 4,
    values: { FALLBACK_MIN_CONFIDENCE: min },
    baselineId: null,
    reason: "test",
    createdBy: 1,
    createdAt: "2026-12-13T00:00:00.000Z",
    status: "active",
  };
}

/** Let fire-and-forget refreshes started by the getter settle. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetRuntimeConfigForTests();
  flag.mockReturnValue(true);
  read.mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("runtime tuning snapshot", () => {
  it("returns the caller's default before any load", async () => {
    expect(getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40)).toBe(40);
    await flush();
  });

  it("returns the default for an unknown key", async () => {
    await refreshRuntimeSnapshot("daily");
    expect(getRuntimeParam("NOT_A_PARAM", "daily", 7)).toBe(7);
  });

  it("shares one in-flight refresh per scope", async () => {
    await Promise.all([refreshRuntimeSnapshot("daily"), refreshRuntimeSnapshot("daily")]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not refresh again inside the TTL and refreshes once after it expires", async () => {
    let now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);

    await refreshRuntimeSnapshot("daily");
    expect(read).toHaveBeenCalledTimes(1);

    now += RUNTIME_TTL_MS - 1;
    getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);

    now += 1;
    getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40);
    getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40);
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps defaults and logs once when the DB read fails", async () => {
    read.mockRejectedValueOnce(new Error("db down"));

    await refreshRuntimeSnapshot("daily");

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40)).toBe(40);
    await flush();
    // The failed refresh stamped loadedAt, so nothing retries inside the TTL.
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("keeps defaults without a DB read when the feature flag is off", async () => {
    flag.mockReturnValue(false);

    await refreshRuntimeSnapshot("daily");

    expect(read).not.toHaveBeenCalled();
    expect(getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40)).toBe(40);
  });

  it("isolates scopes: daily and swing load their own values", async () => {
    read.mockImplementation(async (scope: string) =>
      scope === "daily" ? stored(55) : stored(75),
    );

    await Promise.all([refreshRuntimeSnapshot("daily"), refreshRuntimeSnapshot("swing")]);

    expect(getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40)).toBe(55);
    expect(getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "swing", 40)).toBe(75);
  });

  it("ignores stored values outside the approved bounds", async () => {
    read.mockResolvedValue({ ...stored(500) });

    await refreshRuntimeSnapshot("daily");

    expect(getRuntimeParam("FALLBACK_MIN_CONFIDENCE", "daily", 40)).toBe(40);
  });
});
