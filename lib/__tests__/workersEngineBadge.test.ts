/**
 * Per-instance engine badge on /admin/utils/workers.
 *
 * `isRunning` only describes THIS process. When another instance holds fresh
 * worker leadership, the badge must say so instead of "not started" (and Start
 * Services must stay available). With no holder, the old state is kept.
 */

jest.mock("next-auth/react", () => ({ useSession: jest.fn() }));
jest.mock("next/navigation", () => ({ useRouter: jest.fn() }));
jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock };
});

import { engineBadgeView } from "@/app/admin/utils/workers/page";

const NOW = new Date("2026-12-14T10:00:00.000Z").getTime();
const FRESH = new Date(NOW - 60_000).toISOString();
const STALE = new Date(NOW - 11 * 60_000).toISOString();

const engine = {
  isRunning: false,
  cronDaemon: null,
  workerId: 123,
  instanceId: "this-host-123",
};

const leaderRow = {
  workerId: "leader-worker",
  workerName: "other-host-42",
  status: "idle",
  currentTaskId: null,
  tasksCompleted: 0,
  tasksFailed: 0,
  lastHeartbeat: FRESH,
  cpuUsage: null,
  memoryUsage: null,
};

describe("engineBadgeView", () => {
  test("shows the holder when another instance holds worker leadership", () => {
    expect(engineBadgeView(engine, false, [leaderRow], NOW)).toEqual({
      kind: "standby",
      elsewhere: "other-host-42",
    });
  });

  test("keeps 'not started' when no instance holds worker leadership", () => {
    expect(engineBadgeView(engine, false, [], NOW)).toEqual({ kind: "not-started", elsewhere: null });
  });

  test("keeps 'not started' for a stale holder row", () => {
    expect(engineBadgeView(engine, false, [{ ...leaderRow, lastHeartbeat: STALE }], NOW)).toEqual({
      kind: "not-started",
      elsewhere: null,
    });
  });

  test("does not claim another instance when this instance is the holder", () => {
    expect(
      engineBadgeView(engine, false, [{ ...leaderRow, workerName: "this-host-123" }], NOW),
    ).toEqual({ kind: "not-started", elsewhere: null });
  });

  test("running engine wins over leadership data", () => {
    expect(
      engineBadgeView({ ...engine, isRunning: true }, false, [leaderRow], NOW),
    ).toEqual({ kind: "running", elsewhere: null });
  });

  test("explicit stop still maps to idle when nobody else holds leadership", () => {
    expect(engineBadgeView(engine, true, [], NOW)).toEqual({ kind: "idle", elsewhere: null });
  });
});
