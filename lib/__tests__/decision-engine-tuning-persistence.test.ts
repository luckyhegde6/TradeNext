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

// ─── Spec 54 T1: scoped KV, per-scope version, legacy migration, scoped rollback ───

const scopedParam = (id: string, version: number, minConfidence: number) => ({
  id,
  version,
  values: { FALLBACK_MIN_CONFIDENCE: minConfidence },
  baselineId: null,
  reason: `set ${id}`,
  createdBy: 1,
  createdAt: "2026-12-13T00:00:00.000Z",
  status: "active" as const,
});

function scopedState(dailyVersion: number, swingVersion: number) {
  return {
    shapeVersion: 2,
    scopes: {
      daily: {
        ...config,
        version: dailyVersion,
        currentParamSetId: "ps-daily",
        values: { FALLBACK_MIN_CONFIDENCE: 50 },
        paramSets: { "ps-daily": scopedParam("ps-daily", dailyVersion, 50) },
      },
      swing: {
        ...config,
        version: swingVersion,
        currentParamSetId: "ps-swing",
        values: { FALLBACK_MIN_CONFIDENCE: 70 },
        paramSets: { "ps-swing": scopedParam("ps-swing", swingVersion, 70) },
      },
    },
  };
}

function lastWrittenMetadata() {
  return secret.update.mock.calls[0][0].data.metadata as {
    shapeVersion: number;
    scopes: { daily: TuningConfig; swing: TuningConfig };
  };
}

describe("scoped persistence (Spec 54 T1)", () => {
  it("migrates the legacy flat config into BOTH scopes without loss", async () => {
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: config });

    expect(await readTuningConfig("daily")).toEqual(config);
    expect(await readTuningConfig("swing")).toEqual(config);
  });

  it("a daily apply does not change the swing version or currentParamSetId", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: config });
    secret.update.mockResolvedValue({});

    const res = await writeTuningConfig({
      scope: "daily",
      values: { FALLBACK_MIN_CONFIDENCE: 45 },
      version: 1,
      reason: "daily only",
      adminId: 1,
    });

    expect(res.ok).toBe(true);
    const written = lastWrittenMetadata();
    expect(written.shapeVersion).toBe(2);
    expect(written.scopes.daily.version).toBe(2);
    expect(written.scopes.daily.values).toEqual({ FALLBACK_MIN_CONFIDENCE: 45 });
    expect(written.scopes.swing).toEqual(config);
  });

  it("a swing apply leaves the daily scope untouched", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: config });
    secret.update.mockResolvedValue({});

    const res = await writeTuningConfig({
      scope: "swing",
      values: { FALLBACK_MIN_CONFIDENCE: 60 },
      version: 1,
      reason: "swing only",
      adminId: 1,
    });

    expect(res.ok).toBe(true);
    const written = lastWrittenMetadata();
    expect(written.scopes.swing.version).toBe(2);
    expect(written.scopes.daily).toEqual(config);
  });

  it("concurrent apply in one scope still detects a stale version", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: scopedState(3, 8) });

    const res = await writeTuningConfig({
      scope: "daily",
      values: { FALLBACK_MIN_CONFIDENCE: 55 },
      version: 2,
      reason: "stale daily",
      adminId: 1,
    });

    expect(res).toEqual({ ok: false, error: "stale" });
    expect(secret.update).not.toHaveBeenCalled();
  });

  it("rollback restores only within its scope", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    const state = scopedState(3, 8);
    state.scopes.daily.paramSets["ps-old"] = scopedParam("ps-old", 1, 40);
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: state });
    secret.update.mockResolvedValue({});

    const res = await rollbackTuningConfig({
      scope: "daily",
      targetParamSetId: "ps-old",
      version: 3,
      reason: "revert daily",
      adminId: 9,
    });

    expect(res.ok).toBe(true);
    const written = lastWrittenMetadata();
    expect(written.scopes.daily.version).toBe(4);
    expect(written.scopes.daily.values).toEqual({ FALLBACK_MIN_CONFIDENCE: 40 });
    expect(written.scopes.swing.version).toBe(8);
    expect(written.scopes.swing.currentParamSetId).toBe("ps-swing");
  });

  it("rollback cannot target a param set from another scope", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    secret.findFirst.mockResolvedValue({ id: "s1", metadata: scopedState(3, 8) });

    const res = await rollbackTuningConfig({
      scope: "daily",
      targetParamSetId: "ps-swing",
      version: 3,
      reason: "cross-scope",
      adminId: 9,
    });

    expect(res.ok).toBe(false);
    if (!res.ok && Array.isArray(res.error)) expect(res.error[0].field).toBe("targetParamSetId");
    expect(secret.update).not.toHaveBeenCalled();
  });
});
