/**
 * Tests for task-orchestrator (lib/services/worker/task-orchestrator.ts):
 *   - spawnRegularTask / spawnAsyncTask wake the in-process worker engine after
 *     creating + mirroring a task (fire-and-forget), so the task is not
 *     stranded pending on a serverless instance that never started the loop.
 *   - spawnCronTask does NOT wake it: cron runs inside the poll loop and
 *     re-entering the engine would be a loop.
 *   - A failing wake never breaks task creation.
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"` (SWC needs the
 * global `jest` for jest.mock() hoisting).
 */

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    workerTask: { create: jest.fn() },
    taskEvent: { create: jest.fn() },
    cronJob: { findFirst: jest.fn(), update: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/sqlite", () => ({
  __esModule: true,
  getSqliteFallback: jest.fn(() => null),
}));

// Dynamically imported by the enqueue helpers; mocked so we assert the wake-up
// without starting the real poll loop.
jest.mock("@/lib/services/worker/worker-engine", () => ({
  __esModule: true,
  ensureWorkerEngine: jest.fn().mockResolvedValue(true),
}));

import { spawnAsyncTask, spawnCronTask, spawnRegularTask } from "@/lib/services/worker/task-orchestrator";

const prisma = require("@/lib/prisma").default as Record<string, any>;
const { ensureWorkerEngine: mockEnsureWorkerEngine } = jest.requireMock<{ ensureWorkerEngine: jest.Mock }>(
  "@/lib/services/worker/worker-engine",
);

/** Let the fire-and-forget dynamic import + promise chain settle. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const makeTask = (overrides: Record<string, unknown> = {}) => ({
  id: "task-1",
  name: "Test task",
  taskType: "market_data",
  priority: 5,
  status: "pending",
  createdAt: new Date(),
  ...overrides,
});

describe("task-orchestrator wake-up", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.workerTask.create.mockResolvedValue(makeTask());
    prisma.taskEvent.create.mockResolvedValue({});
    prisma.cronJob.findFirst.mockResolvedValue(null);
    prisma.cronJob.update.mockResolvedValue({});
    mockEnsureWorkerEngine.mockResolvedValue(true);
  });

  it("spawnRegularTask wakes the worker engine and keeps its return value", async () => {
    const task = await spawnRegularTask({ name: "Manual run", taskType: "market_data" });
    await flush();

    expect(task.id).toBe("task-1");
    expect(mockEnsureWorkerEngine).toHaveBeenCalledTimes(1);
  });

  it("spawnAsyncTask wakes the worker engine and keeps its return value", async () => {
    const task = await spawnAsyncTask({ name: "CSV ingest", taskType: "market_data" });
    await flush();

    expect(task.id).toBe("task-1");
    expect(mockEnsureWorkerEngine).toHaveBeenCalledTimes(1);
  });

  it("spawnCronTask does NOT wake the worker engine (cron runs inside the poll loop)", async () => {
    const task = await spawnCronTask("job-1", { name: "Scheduled run", taskType: "market_data" });
    await flush();

    expect(task.id).toBe("task-1");
    expect(mockEnsureWorkerEngine).not.toHaveBeenCalled();
  });

  it("a failing wake never breaks task creation", async () => {
    mockEnsureWorkerEngine.mockRejectedValueOnce(new Error("boom"));

    const task = await spawnRegularTask({ name: "Manual run", taskType: "market_data" });
    await flush();

    expect(task.id).toBe("task-1");
  });
});
