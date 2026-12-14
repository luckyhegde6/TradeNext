/* @jest-environment node */
// Round-2 API hardening: DELETE /api/alerts, from-zip path confinement,
// engine GET live state, alerts/check per-user scoping.

import { NextRequest } from "next/server";
import { DELETE as alertsDELETE } from "@/app/api/alerts/route";
import { POST as fromZipPOST } from "@/app/api/ingest/from-zip/route";
import { GET as engineGET, POST as enginePOST } from "@/app/api/admin/workers/engine/route";
import { POST as checkPOST } from "@/app/api/alerts/check/route";
import { auth } from "@/lib/auth";
import { deleteAlert, checkPriceAlerts, checkCorporateActionAlerts } from "@/lib/services/alertService";
import { createAuditLog } from "@/lib/audit";
import { spawn } from "child_process";
import prisma from "@/lib/prisma";
import { getStockQuote } from "@/lib/stock-service";
import { isWorkerRunning, startWorker, stopWorkerEngine } from "@/lib/services/worker/worker-engine";
import { getCronDaemonStatus, stopCronDaemon } from "@/lib/services/worker/cron-daemon";
import { LEADER_SELF } from "@/lib/services/leader";
import path from "path";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("@/lib/sqlite", () => ({ getSqliteFallback: jest.fn(() => null) }));
jest.mock("@/lib/services/alertService", () => ({
  createAlert: jest.fn(),
  getUserAlerts: jest.fn(),
  markAlertSeen: jest.fn(),
  markAllAlertsSeen: jest.fn(),
  deleteAlert: jest.fn(),
  getAlertCount: jest.fn(),
  updateAlert: jest.fn(),
  checkPriceAlerts: jest.fn(),
  checkCorporateActionAlerts: jest.fn(),
}));
jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn() }));
jest.mock("@/lib/stock-service", () => ({ getStockQuote: jest.fn() }));
jest.mock("child_process", () => ({ spawn: jest.fn(() => ({ unref: jest.fn() })) }));
jest.mock("@/lib/services/decision-engine-tuning/http", () => ({
  requireAdmin: jest.fn(async () => ({ ok: true, session: { adminId: 1 } })),
}));
jest.mock("@/lib/services/worker/worker-engine", () => ({
  startWorker: jest.fn(),
  stopWorkerEngine: jest.fn(),
  isWorkerRunning: jest.fn(() => true),
}));
jest.mock("@/lib/services/worker/cron-daemon", () => ({
  startCronDaemon: jest.fn(async () => ({ alreadyRunning: false, registeredJobs: 0 })),
  stopCronDaemon: jest.fn(),
  getCronDaemonStatus: jest.fn(() => ({ running: true, registeredJobs: 5 })),
}));
jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    alert: { findMany: jest.fn() },
    userAlert: { findMany: jest.fn(), update: jest.fn() },
    notification: { create: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

const mockAuth = auth as jest.Mock;
const mockDeleteAlert = deleteAlert as jest.Mock;
const mockCheckPriceAlerts = checkPriceAlerts as jest.Mock;
const mockCheckCorp = checkCorporateActionAlerts as jest.Mock;
const mockAudit = createAuditLog as jest.Mock;
const mockSpawn = spawn as unknown as jest.Mock;
const mockQuote = getStockQuote as jest.Mock;
const mockIsWorkerRunning = isWorkerRunning as jest.Mock;
const mockCronStatus = getCronDaemonStatus as jest.Mock;
const mockStartWorker = startWorker as jest.Mock;
const mockStopWorker = stopWorkerEngine as jest.Mock;
const mockStopCron = stopCronDaemon as jest.Mock;
const mockPrisma = prisma as unknown as {
  alert: { findMany: jest.Mock };
  userAlert: { findMany: jest.Mock; update: jest.Mock };
  notification: { create: jest.Mock };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockSpawn.mockReturnValue({ unref: jest.fn() });
  mockIsWorkerRunning.mockReturnValue(true);
  mockCronStatus.mockReturnValue({ running: true, registeredJobs: 5 });
  mockCheckCorp.mockResolvedValue({ checked: 0, triggered: 0 });
  mockPrisma.alert.findMany.mockResolvedValue([]);
  mockPrisma.userAlert.findMany.mockResolvedValue([]);
  mockPrisma.userAlert.update.mockResolvedValue({});
  mockPrisma.notification.create.mockResolvedValue({});
  mockQuote.mockResolvedValue({ lastPrice: 100, change: 1 });
});

describe("DELETE /api/alerts", () => {
  const req = () =>
    new NextRequest("http://localhost/api/alerts?action=delete&id=a1", { method: "DELETE" });

  it("returns 401 without a session and deletes nothing", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await alertsDELETE(req());
    expect(res.status).toBe(401);
    expect(mockDeleteAlert).not.toHaveBeenCalled();
  });

  it("returns 400 when the id is missing", async () => {
    mockAuth.mockResolvedValue({ user: { id: "5" } });
    const res = await alertsDELETE(new NextRequest("http://localhost/api/alerts?action=delete", { method: "DELETE" }));
    expect(res.status).toBe(400);
    expect(mockDeleteAlert).not.toHaveBeenCalled();
  });

  it("deletes the owner's alert and audits it", async () => {
    mockAuth.mockResolvedValue({ user: { id: "5" } });
    const res = await alertsDELETE(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mockDeleteAlert).toHaveBeenCalledWith("a1", 5);
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 5, action: "ALERT_DELETE", resource: "Alert", resourceId: "a1" }),
    );
  });
});

describe("POST /api/ingest/from-zip path confinement", () => {
  const post = (zipPath: unknown) =>
    fromZipPOST(
      new NextRequest("http://localhost/api/ingest/from-zip", {
        method: "POST",
        body: JSON.stringify({ zipPath }),
      }),
    );

  it("rejects a non-string path", async () => {
    const res = await post(123);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid zip path" });
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("rejects .. traversal", async () => {
    const res = await post("../../etc/evil.zip");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid zip path" });
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("rejects an absolute path outside the upload root", async () => {
    const outside = path.resolve(process.cwd(), "..", "evil.zip");
    const res = await post(outside);
    expect(res.status).toBe(400);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("spawns the ingest script for a path inside dailyUploads/zip", async () => {
    const res = await post("ok.zip");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "started" });
    expect(mockSpawn).toHaveBeenCalledTimes(1);
    const args = mockSpawn.mock.calls[0][1] as string[];
    expect(args[args.length - 1]).toBe(path.resolve(process.cwd(), "dailyUploads/zip/ok.zip"));
  });
});

describe("GET /api/admin/workers/engine", () => {
  it("returns 401 without admin and starts/stops nothing", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await engineGET();
    expect(res.status).toBe(401);
    expect(mockStartWorker).not.toHaveBeenCalled();
    expect(mockStopWorker).not.toHaveBeenCalled();
  });

  it("returns 401 for a non-admin user", async () => {
    mockAuth.mockResolvedValue({ user: { id: "2", role: "user" } });
    const res = await engineGET();
    expect(res.status).toBe(401);
  });

  it("reports live worker/cron state for an admin", async () => {
    mockAuth.mockResolvedValue({ user: { id: "1", role: "admin" } });
    mockIsWorkerRunning.mockReturnValue(false);
    const res = await engineGET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      isRunning: false,
      cronDaemon: { running: true, registeredJobs: 5 },
      workerId: process.pid,
      instanceId: LEADER_SELF,
    });
  });

  it("keeps POST stop behavior", async () => {
    mockAuth.mockResolvedValue({ user: { id: "1", role: "admin" } });
    const res = await enginePOST(
      new Request("http://localhost/api/admin/workers/engine", { method: "POST", body: JSON.stringify({ action: "stop" }) }),
    );
    expect(res.status).toBe(200);
    expect(mockStopWorker).toHaveBeenCalled();
    expect(mockStopCron).toHaveBeenCalled();
  });
});

describe("POST /api/alerts/check scoping", () => {
  it("non-admin processes only their own UserAlert rows", async () => {
    mockAuth.mockResolvedValue({ user: { id: "7", role: "user" } });
    mockPrisma.alert.findMany.mockResolvedValue([{ id: "sys-1", symbol: "INFY" }]);
    mockPrisma.userAlert.findMany.mockResolvedValue([
      { id: "u1", symbol: "TCS", alertType: "price_above", targetPrice: "200", userId: 7 },
    ]);
    mockQuote.mockResolvedValue({ lastPrice: 250, change: 0 });

    const res = await checkPOST();
    const body = await res.json();

    expect(mockPrisma.alert.findMany).not.toHaveBeenCalled();
    expect(mockCheckCorp).not.toHaveBeenCalled();
    expect(mockCheckPriceAlerts).not.toHaveBeenCalled();
    expect(mockPrisma.userAlert.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: "active", userId: 7 }) }),
    );
    expect(mockPrisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 7 }) }),
    );
    expect(body.corporateActionTriggered).toBe(0);
    expect(body.triggered).toBe(1);
  });

  it("admin keeps global behavior (system alerts, all users, corporate actions)", async () => {
    mockAuth.mockResolvedValue({ user: { id: "1", role: "admin" } });
    mockPrisma.alert.findMany.mockResolvedValue([{ id: "sys-1", symbol: "INFY" }]);
    mockPrisma.userAlert.findMany.mockResolvedValue([
      { id: "u1", symbol: "TCS", alertType: "price_below", targetPrice: "300", userId: 9 },
    ]);
    mockQuote.mockImplementation(async (symbol: string) =>
      symbol === "INFY" ? { lastPrice: 100, change: 1 } : { lastPrice: 250, change: 0 },
    );
    mockCheckCorp.mockResolvedValue({ checked: 2, triggered: 1 });

    const res = await checkPOST();
    const body = await res.json();

    expect(mockPrisma.alert.findMany).toHaveBeenCalled();
    expect(mockCheckPriceAlerts).toHaveBeenCalledWith("INFY", 100, 99);
    expect(mockCheckCorp).toHaveBeenCalled();
    expect(mockPrisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 9 }) }),
    );
    expect(mockPrisma.userAlert.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: "active" }) }),
    );
    expect((mockPrisma.userAlert.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where.userId).toBeUndefined();
    expect(body.corporateActionTriggered).toBe(1);
    expect(body.checked).toBe(4);
    expect(body.triggered).toBe(3);
  });
});
