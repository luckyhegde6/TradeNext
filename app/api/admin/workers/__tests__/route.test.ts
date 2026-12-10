/* @jest-environment node */

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));

jest.mock("@/lib/prisma", () => {
  const task = {
    where: jest.fn(),
    orderBy: jest.fn(),
    limit: jest.fn(),
    all: jest.fn(),
    groupBy: jest.fn(),
    aggregate: jest.fn(),
  };
  task.where.mockReturnValue(task);
  task.orderBy.mockReturnValue(task);
  task.limit.mockReturnValue(task);
  task.groupBy.mockReturnValue(task);
  return { __esModule: true, default: { orm: { public: { WorkerTask: task } } } };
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
  getTaskStats: jest.fn().mockResolvedValue({ pending: 0, running: 0, completed: 0, failed: 0 }),
}));

jest.mock("@/lib/services/worker/worker-service", () => ({ executeTask: jest.fn() }));

jest.mock("@/lib/services/recommendationCronService", () => ({
  recordCronRun: jest.fn(),
  RECOMMENDATION_CRON_NAME: "Daily Recommendations",
  RECOMMENDATION_PERFORMANCE_CRON_NAME: "Recommendation Performance",
}));

import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { GET } from "@/app/api/admin/workers/route";

const authMock = jest.mocked(auth);
const taskMock = prisma.orm.public.WorkerTask as {
  where: jest.Mock;
  orderBy: jest.Mock;
  limit: jest.Mock;
  all: jest.Mock;
  groupBy: jest.Mock;
  aggregate: jest.Mock;
};

describe("GET /api/admin/workers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockResolvedValue({ user: { role: "admin", id: "1" } } as never);
    taskMock.where.mockReturnValue(taskMock);
    taskMock.orderBy.mockReturnValue(taskMock);
    taskMock.limit.mockReturnValue(taskMock);
    taskMock.groupBy.mockReturnValue(taskMock);
    taskMock.all.mockResolvedValue([{ id: "t1", createdAt: "2026-12-10T10:00:00Z" }]);
    taskMock.aggregate.mockResolvedValue([]);
  });

  it("orders worker tasks strictly by createdAt descending, not priority", async () => {
    const res = await GET(new Request("http://localhost/api/admin/workers?limit=50"));
    expect(res.status).toBe(200);

    expect(taskMock.orderBy).toHaveBeenCalledTimes(1);
    const orderFn = taskMock.orderBy.mock.calls[0][0];
    const createdDesc = jest.fn(() => "createdAt:desc");
    const priorityDesc = jest.fn(() => "priority:desc");
    expect(orderFn({ createdAt: { desc: createdDesc }, priority: { desc: priorityDesc } })).toBe("createdAt:desc");
    expect(createdDesc).toHaveBeenCalledTimes(1);
    expect(priorityDesc).not.toHaveBeenCalled();
  });
});
