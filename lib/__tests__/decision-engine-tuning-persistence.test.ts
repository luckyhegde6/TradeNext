// lib/__tests__/decision-engine-tuning-persistence.test.ts
// Spec 50 §12: Secret.metadata KV, optimistic version, rollback, flag.

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    secret: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { db8 } from "@/lib/prisma";
import {
  isTuningEnabled,
  readTuningConfig,
  rollbackTuningConfig,
  writeTuningConfig,
} from "@/lib/services/decision-engine-tuning/persistence";
import type { TuningConfig } from "@/lib/services/decision-engine-tuning/types";

const secret = (db8 as any).secret;

const config: TuningConfig = {
  currentParamSetId: "ps-old",
  paramSets: {
    "ps-old": {
      id: "ps-old",
      version: 1,
      values: { FALLBACK_MIN_CONFIDENCE: 40 },
      baselineId: null,
      reason: "initial",
      createdBy: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      status: "active",
    },
  },
  version: 1,
  values: { FALLBACK_MIN_CONFIDENCE: 40 },
  baselineId: null,
  reason: "initial",
  createdBy: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  status: "active",
};

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.DECISION_ENGINE_TUNING_ENABLED;
});

afterEach(() => {
  delete process.env.DECISION_ENGINE_TUNING_ENABLED;
});

describe("decision-engine-tuning persistence", () => {
  it("flag is disabled by default", () => {
    expect(isTuningEnabled()).toBe(false);
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    expect(isTuningEnabled()).toBe(true);
  });

  it("read returns null on missing, invalid, or DB failure", async () => {
    secret.findFirst.mockResolvedValueOnce(null);
    expect(await readTuningConfig()).toBeNull();

    secret.findFirst.mockResolvedValueOnce({ metadata: { nope: true } });
    expect(await readTuningConfig()).toBeNull();

    secret.findFirst.mockRejectedValueOnce(new Error("db down"));
    expect(await readTuningConfig()).toBeNull();
  });

  it("read returns a valid stored config", async () => {
    secret.findFirst.mockResolvedValue({ metadata: config });
    expect(await readTuningConfig()).toEqual(config);
  });

  it("write is refused while the flag is disabled", async () => {
    const res = await writeTuningConfig({
      values: { FALLBACK_MIN_CONFIDENCE: 45 },
      version: 1,
      reason: "test",
      adminId: 1,
    });
    expect(res).toEqual({ ok: false, error: "disabled" });
    expect(secret.update).not.toHaveBeenCalled();
  });

  it("write rejects an empty reason", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    const res = await writeTuningConfig({
      values: { FALLBACK_MIN_CONFIDENCE: 45 },
      version: 1,
      reason: "  ",
      adminId: 1,
    });
    expect(res.ok).toBe(false);
    if (!res.ok && Array.isArray(res.error)) expect(res.error[0].field).toBe("reason");
  });

  it("write rejects a stale version and leaves known-good unchanged", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: config });

    const res = await writeTuningConfig({
      values: { FALLBACK_MIN_CONFIDENCE: 45 },
      version: 0,
      reason: "stale",
      adminId: 1,
    });

    expect(res).toEqual({ ok: false, error: "stale" });
    expect(secret.update).not.toHaveBeenCalled();
  });

  it("write creates a new version and supersedes the previous set", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: config });
    secret.update.mockResolvedValue({});

    const res = await writeTuningConfig({
      values: { FALLBACK_MIN_CONFIDENCE: 45 },
      version: 1,
      reason: "tighten",
      adminId: 7,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.version).toBe(2);
    expect(res.value.values).toEqual({ FALLBACK_MIN_CONFIDENCE: 45 });
    expect(res.value.paramSets["ps-old"].status).toBe("superseded");
    expect(secret.update).toHaveBeenCalledTimes(1);
  });

  it("rollback restores a previous known-good set as a NEW version", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    const latest: TuningConfig = {
      ...config,
      currentParamSetId: "ps-new",
      version: 2,
      paramSets: {
        ...config.paramSets,
        "ps-new": { ...config.paramSets["ps-old"], id: "ps-new", version: 2, values: { FALLBACK_MIN_CONFIDENCE: 60 } },
      },
      values: { FALLBACK_MIN_CONFIDENCE: 60 },
    };
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: latest });
    secret.update.mockResolvedValue({});

    const res = await rollbackTuningConfig({
      targetParamSetId: "ps-old",
      version: 2,
      reason: "revert",
      adminId: 9,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.version).toBe(3);
    expect(res.value.values).toEqual({ FALLBACK_MIN_CONFIDENCE: 40 });
    expect(res.value.baselineId).toBe("ps-new");
  });

  it("rollback rejects an unknown target", async () => {
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: config });

    const res = await rollbackTuningConfig({
      targetParamSetId: "ps-missing",
      version: 1,
      reason: "revert",
      adminId: 9,
    });

    expect(res.ok).toBe(false);
    if (!res.ok && Array.isArray(res.error)) expect(res.error[0].field).toBe("targetParamSetId");
  });
});
