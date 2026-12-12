/* @jest-environment node */
// Spec 51 Q4 decision: "Run Now" is ASYNC. The route must enqueue (pending)
// and return a queued task id; the worker drains it. It must not execute the
// task inside the HTTP request.

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    workerTask: { findFirst: jest.fn(), update: jest.fn() },
  });
  return { __esModule: true, default: mock };
});

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@/lib/services/worker/task-orchestrator", () => ({
  spawnCronTask: jest.fn(),
  spawnAsyncTask: jest.fn(),
  spawnRegularTask: jest.fn(),
  getTaskWithEvents: jest.fn(),
  getTaskStats: jest.fn(),
}));

jest.mock("@/lib/services/worker/worker-service", () => ({ executeTask: jest.fn() }));

jest.mock("@/lib/services/recommendationCronService", () => ({
  recordCronRun: jest.fn(),
  RECOMMENDATION_CRON_NAME: "Daily Recommendations",
  RECOMMENDATION_PERFORMANCE_CRON_NAME: "Recommendation Performance",
}));

import { PATCH } from "@/app/api/admin/workers/route";
import { auth } from "@/lib/auth";
import { executeTask } from "@/lib/services/worker/worker-service";

const authMock = auth as jest.Mock;
const executeMock = executeTask as jest.Mock;
const workerTask = (require("@/lib/prisma").default as any).workerTask as {
  findFirst: jest.Mock;
  update: jest.Mock;
};

function runNow(): Promise<Response> {
  return PATCH(
    new Request("http://localhost/api/admin/workers", {
      method: "PATCH",
      body: JSON.stringify({ action: "runNow", taskId: "t1" }),
    }),
  ) as Promise<Response>;
}

beforeEach(() => {
  jest.clearAllMocks();
  authMock.mockResolvedValue({ user: { role: "admin", id: "1" } });
  workerTask.update.mockResolvedValue({});
});

it("queues Run Now asynchronously and never executes in the request", async () => {
  workerTask.findFirst.mockResolvedValue({
    id: "t1",
    taskType: "recommendations",
    status: "pending",
    payload: {},
    cronJobId: null,
  });

  const res = await runNow();
  const json = await res.json();

  expect(res.status).toBe(202);
  expect(json).toMatchObject({ success: true, action: "runNow", taskId: "t1", queued: true });
  expect(executeMock).not.toHaveBeenCalled();
  expect(workerTask.update).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: "t1" }, data: expect.objectContaining({ status: "pending" }) }),
  );
});

it("returns 401 for a non-admin", async () => {
  authMock.mockResolvedValue(null);
  const res = await runNow();
  expect(res.status).toBe(401);
  expect(workerTask.update).not.toHaveBeenCalled();
});
