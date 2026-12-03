/* @jest-environment node */

/**
 * SRE hardening for the standalone external-worker API
 * `GET/PUT /api/admin/workers/execute`:
 *  - Requires an ADMIN session (was previously NO auth on a public site);
 *    unauthenticated / non-admin -> 401 before any DB access.
 *  - GET claims a pending task ATOMICALLY via updateMany({id, status:"pending"})
 *    (was prisma.workerTask.update by id — non-atomic double-claim); losers of
 *    a race get count=0 -> no task; no pending -> no task.
 *  - PUT only accepts terminal status `completed|failed` (was arbitrary
 *    passthrough); failed tasks requeue `pending` + retryCount++ while
 *    retryCount < maxRetries (preserved); invalid payload -> 400.
 */

import { GET, PUT } from "@/app/api/admin/workers/execute/route";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";

jest.mock("@/lib/auth", () => ({ __esModule: true, auth: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    workerTask: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
  },
}));

const wt = (prisma as unknown as { workerTask: Record<string, jest.Mock> }).workerTask;

const req = (qs = "", body?: unknown) =>
  new Request(`http://localhost/api/admin/workers/execute${qs}`, {
    method: body === undefined ? "GET" : "PUT",
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue({ user: { id: "admin-1", role: "admin" } });
});

describe("auth", () => {
  it("GET rejects unauthenticated with 401 (no DB read)", async () => {
    (auth as jest.Mock).mockResolvedValue(null);
    const res = await GET(req("?workerId=w1"));
    expect(res.status).toBe(401);
    expect(wt.findFirst).not.toHaveBeenCalled();
    expect(wt.updateMany).not.toHaveBeenCalled();
  });

  it("GET rejects non-admin with 401", async () => {
    (auth as jest.Mock).mockResolvedValue({ user: { id: "u1", role: "user" } });
    const res = await GET(req("?workerId=w1"));
    expect(res.status).toBe(401);
    expect(wt.findFirst).not.toHaveBeenCalled();
  });

  it("PUT rejects unauthenticated with 401 (no DB write)", async () => {
    (auth as jest.Mock).mockResolvedValue(null);
    const res = await PUT(req("", { taskId: "t1", status: "completed" }));
    expect(res.status).toBe(401);
    expect(wt.update).not.toHaveBeenCalled();
    expect(wt.findUnique).not.toHaveBeenCalled();
  });

  it("PUT rejects non-admin with 401", async () => {
    (auth as jest.Mock).mockResolvedValue({ user: { id: "u1", role: "user" } });
    const res = await PUT(req("", { taskId: "t1", status: "completed" }));
    expect(res.status).toBe(401);
    expect(wt.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/workers/execute — atomic claim", () => {
  it("requires workerId", async () => {
    const res = await GET(req());
    expect(res.status).toBe(400);
  });

  it("no pending task -> task null", async () => {
    wt.findFirst.mockResolvedValue(null);
    const res = await GET(req("?workerId=w1"));
    expect(res.status).toBe(200);
    expect((await res.json()).task).toBeNull();
    expect(wt.updateMany).not.toHaveBeenCalled();
  });

  it("claims atomically with updateMany({id,status:'pending'}); count=1 wins", async () => {
    wt.findFirst.mockResolvedValue({ id: "t1", taskType: "cleanup", status: "pending" });
    wt.updateMany.mockResolvedValue({ count: 1 });
    wt.findUnique.mockResolvedValue({ id: "t1", status: "running", assignedTo: "w1" });

    const res = await GET(req("?workerId=w1"));
    const body = await res.json();

    expect(wt.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", status: "pending" },
      data: { status: "running", assignedTo: "w1", startedAt: expect.any(Date) },
    });
    expect(wt.update).not.toHaveBeenCalled(); // no non-atomic update
    expect(body.task).toMatchObject({ id: "t1", status: "running", assignedTo: "w1" });
  });

  it("lost race -> count=0 -> no task, no double claim", async () => {
    wt.findFirst.mockResolvedValue({ id: "t1", taskType: "cleanup", status: "pending" });
    wt.updateMany.mockResolvedValue({ count: 0 });

    const res = await GET(req("?workerId=w2"));
    const body = await res.json();
    expect(body.task).toBeNull();
    expect(body.message).toBe("Task already claimed");
    expect(wt.findUnique).not.toHaveBeenCalled();
  });
});

describe("PUT /api/admin/workers/execute — terminal status only", () => {
  it("rejects arbitrary status with 400", async () => {
    const res = await PUT(req("", { taskId: "t1", status: "pending" }));
    expect(res.status).toBe(400);
    expect(wt.update).not.toHaveBeenCalled();
  });

  it("rejects missing taskId/status with 400", async () => {
    const res = await PUT(req("", { status: "completed" }));
    expect(res.status).toBe(400);
  });

  it("completed -> 200", async () => {
    wt.update.mockResolvedValue({ id: "t1", status: "completed" });
    const res = await PUT(req("", { taskId: "t1", status: "completed", result: { ok: true } }));
    expect(res.status).toBe(200);
    expect(wt.update.mock.calls[0][0].data).toMatchObject({ status: "completed", completedAt: expect.any(Date) });
  });

  it("failed + retryCount < maxRetries -> requeue pending + retryCount++ (preserved)", async () => {
    wt.findUnique.mockResolvedValue({ id: "t1", retryCount: 1, maxRetries: 3 });
    wt.update.mockResolvedValue({ id: "t1", status: "pending" });
    const res = await PUT(req("", { taskId: "t1", status: "failed", error: "boom" }));
    expect(res.status).toBe(200);
    const data = wt.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "pending", retryCount: { increment: 1 }, assignedTo: null, startedAt: null, completedAt: expect.any(Date), error: "boom" });
  });

  it("failed + retryCount >= maxRetries -> stays failed", async () => {
    wt.findUnique.mockResolvedValue({ id: "t1", retryCount: 3, maxRetries: 3 });
    wt.update.mockResolvedValue({ id: "t1", status: "failed" });
    await PUT(req("", { taskId: "t1", status: "failed", error: "boom" }));
    const data = wt.update.mock.calls[0][0].data;
    expect(data.status).toBe("failed");
    expect(data.retryCount).toBeUndefined();
  });
});
