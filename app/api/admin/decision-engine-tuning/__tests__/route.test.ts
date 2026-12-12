/* @jest-environment node */

// Spec 50 admin routes: auth, Zod, bounds, version gating, audit, honest metrics.
// Prisma is the real Prisma-8 facade over legacy mocks; no DB is touched.

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    secret: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
    recommendationTracker: { findMany: jest.fn() },
    swingSignal: { findMany: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn().mockResolvedValue(null) }));

import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { GET as getConfig } from "@/app/api/admin/decision-engine-tuning/config/route";
import { GET as getMetrics } from "@/app/api/admin/decision-engine-tuning/metrics/route";
import { POST as postValidate } from "@/app/api/admin/decision-engine-tuning/validate/route";
import { POST as postApply } from "@/app/api/admin/decision-engine-tuning/apply/route";
import { POST as postRollback } from "@/app/api/admin/decision-engine-tuning/rollback/route";

const authMock = auth as jest.Mock;
const auditMock = createAuditLog as jest.Mock;
const prismaMock = prisma as unknown as {
  secret: { findFirst: jest.Mock; update: jest.Mock; create: jest.Mock };
  recommendationTracker: { findMany: jest.Mock };
  swingSignal: { findMany: jest.Mock };
};

const BASE = "http://localhost/api/admin/decision-engine-tuning";

function post(path: string, body: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function configMetadata(overrides: Record<string, unknown> = {}) {
  return {
    currentParamSetId: null,
    paramSets: {},
    version: 0,
    values: {},
    baselineId: null,
    reason: "",
    createdBy: 1,
    createdAt: "2026-12-12T00:00:00.000Z",
    status: "active",
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.DECISION_ENGINE_TUNING_ENABLED;
  authMock.mockResolvedValue({ user: { id: "1", role: "admin", email: "admin@tradenext6.app" } });
  auditMock.mockResolvedValue(null);
  prismaMock.secret.findFirst.mockResolvedValue(null);
  prismaMock.secret.update.mockResolvedValue({});
  prismaMock.secret.create.mockResolvedValue({});
  prismaMock.recommendationTracker.findMany.mockResolvedValue([]);
  prismaMock.swingSignal.findMany.mockResolvedValue([]);
});

afterEach(() => {
  delete process.env.DECISION_ENGINE_TUNING_ENABLED;
});

describe("admin auth on all five routes", () => {
  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    expect((await getConfig(new Request(`${BASE}/config`))).status).toBe(401);
    expect((await getMetrics(new Request(`${BASE}/metrics?scope=daily`))).status).toBe(401);
    expect((await postValidate(post("/validate", {}))).status).toBe(401);
    expect((await postApply(post("/apply", {}))).status).toBe(401);
    expect((await postRollback(post("/rollback", {}))).status).toBe(401);
  });

  it("returns 403 for a non-admin", async () => {
    authMock.mockResolvedValue({ user: { id: "2", role: "user" } });
    expect((await getConfig(new Request(`${BASE}/config`))).status).toBe(403);
    expect((await getMetrics(new Request(`${BASE}/metrics?scope=daily`))).status).toBe(403);
    expect((await postValidate(post("/validate", {}))).status).toBe(403);
    expect((await postApply(post("/apply", {}))).status).toBe(403);
    expect((await postRollback(post("/rollback", {}))).status).toBe(403);
  });
});

describe("GET config", () => {
  it("returns inventory, version, and the feature flag without secrets", async () => {
    const res = await getConfig(new Request(`${BASE}/config`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.version).toBe(0);
    expect(body.data.paramSetId).toBeNull();
    expect(body.data.params).toHaveLength(4);
    expect(body.data.params.every((p: { key: string }) => !p.key.includes("SECRET"))).toBe(true);
    expect(body.data.featureFlag).toBe("disabled");
  });

  it("rejects an invalid scope with 400", async () => {
    const res = await getConfig(new Request(`${BASE}/config?scope=bogus`));
    expect(res.status).toBe(400);
  });
});

describe("GET metrics", () => {
  it("requires a scope", async () => {
    expect((await getMetrics(new Request(`${BASE}/metrics`))).status).toBe(400);
  });

  it("returns insufficient-data for a paramSetId (no attribution exists)", async () => {
    const res = await getMetrics(new Request(`${BASE}/metrics?scope=daily&paramSetId=abc`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("insufficient-data");
    expect(body.data.hitRate).toBeUndefined();
    expect(body.data.averageReturnPct).toBeUndefined();
  });

  it("computes an aggregate for eligible terminal rows", async () => {
    prismaMock.recommendationTracker.findMany.mockResolvedValue([
      { status: "target_achieved", entryPrice: 100, currentPrice: 110 },
      { status: "stop_loss_hit", entryPrice: 100, currentPrice: 90 },
      { status: "pending", entryPrice: 100, currentPrice: 101 },
    ]);
    const res = await getMetrics(new Request(`${BASE}/metrics?scope=daily`));
    const body = await res.json();
    expect(body.data.status).toBe("ok");
    expect(body.data.sampleCount).toBe(2);
    expect(body.data.hitRate).toBe(0.5);
  });
});

describe("POST validate", () => {
  it("returns 400 for a Zod-invalid body and does not audit", async () => {
    const res = await postValidate(post("/validate", { scope: "daily" }));
    expect(res.status).toBe(400);
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("dry-runs a valid set with no write and audits the attempt", async () => {
    const res = await postValidate(
      post("/validate", { scope: "daily", values: { FALLBACK_MIN_CONFIDENCE: 45 }, version: 0 }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.valid).toBe(true);
    expect(body.data.violations).toEqual([]);
    expect(body.data.resolved).toHaveLength(1);
    expect(prismaMock.secret.update).not.toHaveBeenCalled();
    expect(prismaMock.secret.create).not.toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DECISION_TUNING_VALIDATED", resource: "decision_engine_tuning" }),
    );
  });

  it("returns field-level violations for an out-of-range value", async () => {
    const res = await postValidate(
      post("/validate", { scope: "daily", values: { FALLBACK_MIN_CONFIDENCE: 500 }, version: 0 }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("Validation error");
    expect(body.violations.length).toBeGreaterThan(0);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "DECISION_TUNING_VALIDATED" }));
  });
});

describe("POST apply", () => {
  const validBody = {
    scope: "daily",
    values: { FALLBACK_MIN_CONFIDENCE: 45 },
    version: 0,
    reason: "raise floor",
    confirm: true,
  };

  it("returns 400 for an empty reason", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    const res = await postApply(post("/apply", { ...validBody, reason: "" }));
    expect(res.status).toBe(400);
    expect(prismaMock.secret.update).not.toHaveBeenCalled();
  });

  it("returns 400 unless confirm is literally true", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    const res = await postApply(post("/apply", { ...validBody, confirm: false }));
    expect(res.status).toBe(400);
  });

  it("returns 403 when the tuning flag is disabled and audits the rejection", async () => {
    const res = await postApply(post("/apply", validBody));
    expect(res.status).toBe(403);
    expect(prismaMock.secret.update).not.toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "DECISION_TUNING_REJECTED" }));
  });

  it("returns 409 on a stale version and leaves the known-good config unchanged", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    prismaMock.secret.findFirst.mockResolvedValue({ id: 10, metadata: configMetadata({ version: 2 }) });
    const res = await postApply(post("/apply", validBody));
    expect(res.status).toBe(409);
    expect(prismaMock.secret.update).not.toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "DECISION_TUNING_REJECTED" }));
  });

  it("applies a valid set and audits the success", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    prismaMock.secret.findFirst.mockResolvedValue({ id: 10, metadata: configMetadata({ version: 0 }) });
    const res = await postApply(post("/apply", validBody));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.version).toBe(1);
    expect(prismaMock.secret.update).toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DECISION_TUNING_APPLIED", resource: "decision_engine_tuning" }),
    );
  });
});

describe("POST rollback", () => {
  const metadata = configMetadata({
    version: 1,
    currentParamSetId: "p1",
    values: { FALLBACK_MIN_CONFIDENCE: 42 },
    paramSets: {
      p1: {
        id: "p1",
        version: 1,
        values: { FALLBACK_MIN_CONFIDENCE: 42 },
        baselineId: null,
        reason: "initial",
        createdBy: 1,
        createdAt: "2026-12-12T00:00:00.000Z",
        status: "active",
      },
    },
  });

  it("restores the target param set as a new version and audits it", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    prismaMock.secret.findFirst.mockResolvedValue({ id: 10, metadata });
    const res = await postRollback(
      post("/rollback", {
        scope: "daily",
        targetParamSetId: "p1",
        version: 1,
        reason: "revert",
        confirm: true,
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.version).toBe(2);
    expect(prismaMock.secret.update).toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DECISION_TUNING_ROLLED_BACK", resource: "decision_engine_tuning" }),
    );
  });

  it("returns 400 for a Zod-invalid body (missing confirm)", async () => {
    const res = await postRollback(
      post("/rollback", { scope: "daily", targetParamSetId: "p1", version: 1, reason: "revert" }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an unknown target param set with 400", async () => {
    process.env.DECISION_ENGINE_TUNING_ENABLED = "true";
    prismaMock.secret.findFirst.mockResolvedValue({ id: 10, metadata });
    const res = await postRollback(
      post("/rollback", {
        scope: "daily",
        targetParamSetId: "missing",
        version: 1,
        reason: "revert",
        confirm: true,
      }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.secret.update).not.toHaveBeenCalled();
  });
});
