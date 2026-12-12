/* @jest-environment node */

/**
 * Spec 52 — Admin API auth hardening.
 *
 * Pins the guard contract for the seven audited paths:
 *  - admin-only routes: 401 unauthenticated, 403 non-admin, and NO side
 *    effect (cache clear, ingestion, spawn, NSE fetch, price flush) before
 *    the guard;
 *  - /api/alerts/check: 401 unauthenticated; a non-admin only processes
 *    their own user alerts (no global corporate-action scan);
 *  - /api/admin/db-health + db-usage: role === "admin" on top of the
 *    existing session check, with unchanged response shapes for admins.
 */

import { GET as cacheGET } from "@/app/api/cache/route";
import { POST as ingestRunPOST } from "@/app/api/ingest/run/route";
import { POST as fromZipPOST } from "@/app/api/ingest/from-zip/route";
import { POST as alertsCheckPOST } from "@/app/api/alerts/check/route";
import { POST as dbHealthPOST } from "@/app/api/admin/db-health/route";
import { GET as dbUsageGET } from "@/app/api/admin/db-usage/route";
import { GET as resultsComparisonGET } from "@/app/api/admin/nse/results-comparison/route";

import { auth } from "@/lib/auth";
import { clearAllCaches } from "@/lib/cache";
import { runIngestion } from "@/lib/services/ingestService";
import { spawn } from "child_process";
import { checkCorporateActionAlerts } from "@/lib/services/alertService";
import { getFinancialResultsComparison } from "@/lib/index-service";
import { flushDailyPricesToDb } from "@/lib/services/priceCache";

jest.mock("@/lib/auth", () => ({ __esModule: true, auth: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })),
  },
}));
jest.mock("@/lib/cache", () => ({
  getCacheMetrics: jest.fn(() => ({
    mainCache: { keys: 0 },
    hotCache: { keys: 0 },
    staticCache: { keys: 0 },
  })),
  cleanupExpiredKeys: jest.fn(),
  clearAllCaches: jest.fn(),
  hotCache: { flushAll: jest.fn() },
  staticCache: { flushAll: jest.fn() },
}));
jest.mock("@/lib/services/ingestService", () => ({
  runIngestion: jest.fn(async () => ({ status: "ok", rows: 3 })),
}));
jest.mock("child_process", () => ({
  spawn: jest.fn(() => ({ unref: jest.fn() })),
}));
jest.mock("@/lib/services/alertService", () => ({
  checkPriceAlerts: jest.fn(async () => undefined),
  checkCorporateActionAlerts: jest.fn(async () => ({ checked: 1, triggered: 0 })),
}));
jest.mock("@/lib/stock-service", () => ({
  getStockQuote: jest.fn(async () => ({ lastPrice: 100, change: 1 })),
}));
jest.mock("@/lib/index-service", () => ({
  getFinancialResultsComparison: jest.fn(async () => ({
    issuerName: "ITC Limited",
    resCmpData: [],
  })),
}));
jest.mock("@/lib/prisma", () => {
  const chain = () => {
    const c: Record<string, unknown> = {};
    c.where = jest.fn(() => c);
    c.select = jest.fn(() => c);
    c.all = jest.fn(async () => []);
    c.update = jest.fn(async () => ({}));
    c.create = jest.fn(async () => ({}));
    return c;
  };
  return {
    __esModule: true,
    default: { orm: { public: {} } },
    db8: { orm: { public: { Alert: chain(), UserAlert: chain(), Notification: chain() } } },
    dbOpsCounter: { reads: 5, writes: 2, _day: "2026-12-12" },
    isDbWriteBudgetExceeded: jest.fn(() => false),
    WRITE_BUDGET_CONFIG: 8000,
    getDbErrorLog: jest.fn(() => []),
    getIstDayKey: jest.fn(() => "2026-12-12"),
    getDbErrorCounts: jest.fn(() => ({})),
  };
});
jest.mock("@/lib/sqlite", () => ({
  ensureSqliteBackup: jest.fn(async () => null),
  getSqliteFallback: jest.fn(() => null),
  exportSqliteBackup: jest.fn(() => null),
  restoreSqliteBackup: jest.fn(async () => ({ db: 24 })),
  getWriteBehindStats: jest.fn(() => ({})),
  flushWriteBehind: jest.fn(async () => ({ flushed: {}, retained: 0, pending: 0 })),
  probePrismaNow: jest.fn(async () => ({ available: true, latencyMs: 5 })),
  probeDbTimeNow: jest.fn(async () => ({ available: true, latencyMs: 5, dbIso: "2026-12-12T00:00:00.000Z" })),
  getDbLogFiles: jest.fn(() => []),
  readDbLogFile: jest.fn(() => []),
  exportDbLogsAsNdjson: jest.fn(() => null),
  pushSqliteToPrisma: jest.fn(async () => null),
  hasSyncHistoryTable: jest.fn(() => false),
  getOutboxPending: jest.fn(() => 0),
  getSqliteDerivedCounts: jest.fn(() => ({})),
}));
jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn(async () => undefined) }));
jest.mock("@/lib/services/priceCache", () => ({
  getDailyPriceCacheStatus: jest.fn(() => ({})),
  flushDailyPricesToDb: jest.fn(async () => ({ rows: 0, errors: 0 })),
}));
jest.mock("@/lib/services/leader", () => ({
  getLeaderInfo: jest.fn(async () => ({})),
  getLeaderWatchStatuses: jest.fn(() => ({})),
  LEADER_SELF: "test-instance",
  LEADER_STALENESS_MS: 600000,
  LEADER_HEARTBEAT_MS: 300000,
  LEADER_CLAIM_FAST_MS: 60000,
  LEADER_CLAIM_SLOW_MS: 300000,
}));
jest.mock("@/lib/services/readTier", () => ({ getReadMetrics: jest.fn(() => ({})) }));
jest.mock("@/lib/services/degradedMode", () => ({
  DEGRADED_MODE_SETTINGS: ["auto", "force", "off"],
  ENTER_RATIO: 0.9,
  EXIT_RATIO: 0.8,
  getDegradedState: jest.fn(() => ({ active: false, mode: "auto" })),
}));
jest.mock("@/lib/services/worker/degradedQueue", () => ({
  DEGRADED_QUEUE_LIMITS: { DEDUP_WINDOW_MS: 1, DEFAULT_MAX_PER_PASS: 5, STALE_RUNNING_MS: 1 },
  getDegradedQueueStatus: jest.fn(() => ({ pending: 0, running: 0 })),
}));
jest.mock("@/lib/services/degradedLeader", () => ({
  getDegradedLeaderStatus: jest.fn(async () => ({ source: "unavailable" })),
}));
jest.mock("@/lib/services/timeCorrection", () => ({
  getTimeDiagnostics: jest.fn(() => ({ hasCorrection: false, offsetMinutes: 0 })),
  parseIstDateTimeLocal: jest.fn(() => new Date("2026-12-12T00:00:00.000Z")),
  computeCorrectionOffsetMinutes: jest.fn(() => 0),
  saveCorrection: jest.fn(),
  clearCorrection: jest.fn(),
}));
jest.mock("@/lib/services/worker/task-orchestrator", () => ({
  spawnRegularTask: jest.fn(async () => ({ id: "task-1" })),
}));

const authMock = auth as jest.Mock;
const clearAllCachesMock = clearAllCaches as jest.Mock;
const runIngestionMock = runIngestion as jest.Mock;
const spawnMock = spawn as jest.Mock;
const checkCorporateActionAlertsMock = checkCorporateActionAlerts as jest.Mock;
const getFinancialResultsComparisonMock = getFinancialResultsComparison as jest.Mock;
const flushDailyPricesToDbMock = flushDailyPricesToDb as jest.Mock;

const ADMIN = { user: { id: "1", email: "admin@tradenext6.app", role: "admin" } };
const USER = { user: { id: "2", email: "demo@tradenext6.app", role: "user" } };

const jsonPost = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  jest.clearAllMocks();
});

describe("/api/cache GET is admin-only", () => {
  const req = () => new Request("http://localhost/api/cache?action=clear-all");

  it("401 unauthenticated and does not clear caches", async () => {
    authMock.mockResolvedValue(null);
    const res = await cacheGET(req());
    expect(res.status).toBe(401);
    expect(clearAllCachesMock).not.toHaveBeenCalled();
  });

  it("403 non-admin and does not clear caches", async () => {
    authMock.mockResolvedValue(USER);
    const res = await cacheGET(req());
    expect(res.status).toBe(403);
    expect(clearAllCachesMock).not.toHaveBeenCalled();
  });

  it("admin clears caches (existing behavior)", async () => {
    authMock.mockResolvedValue(ADMIN);
    const res = await cacheGET(req());
    expect(res.status).toBe(200);
    expect(clearAllCachesMock).toHaveBeenCalledTimes(1);
  });
});

describe("/api/ingest/run POST is admin-only", () => {
  const req = () => jsonPost("http://localhost/api/ingest/run", {});

  it("401 unauthenticated and does not run ingestion", async () => {
    authMock.mockResolvedValue(null);
    const res = await ingestRunPOST(req());
    expect(res.status).toBe(401);
    expect(runIngestionMock).not.toHaveBeenCalled();
  });

  it("403 non-admin and does not run ingestion", async () => {
    authMock.mockResolvedValue(USER);
    const res = await ingestRunPOST(req());
    expect(res.status).toBe(403);
    expect(runIngestionMock).not.toHaveBeenCalled();
  });

  it("admin runs ingestion (existing behavior)", async () => {
    authMock.mockResolvedValue(ADMIN);
    const res = await ingestRunPOST(req());
    expect(res.status).toBe(200);
    expect(runIngestionMock).toHaveBeenCalledTimes(1);
  });
});

describe("/api/ingest/from-zip POST is admin-only", () => {
  const req = () => jsonPost("http://localhost/api/ingest/from-zip", { zipPath: "dailyUploads/zip/x.zip" });

  it("401 unauthenticated and does not spawn", async () => {
    authMock.mockResolvedValue(null);
    const res = await fromZipPOST(req());
    expect(res.status).toBe(401);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("403 non-admin and does not spawn", async () => {
    authMock.mockResolvedValue(USER);
    const res = await fromZipPOST(req());
    expect(res.status).toBe(403);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("admin keeps the existing spawn behavior", async () => {
    authMock.mockResolvedValue(ADMIN);
    const res = await fromZipPOST(req());
    expect(res.status).toBe(200);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });
});

describe("/api/alerts/check POST requires a signed-in user (not admin-only)", () => {
  it("401 unauthenticated and does not process alerts", async () => {
    authMock.mockResolvedValue(null);
    const res = await alertsCheckPOST();
    expect(res.status).toBe(401);
    expect(checkCorporateActionAlertsMock).not.toHaveBeenCalled();
  });

  it("processes for a signed-in non-admin user without the global corporate-action scan", async () => {
    authMock.mockResolvedValue(USER);
    const res = await alertsCheckPOST();
    expect(res.status).toBe(200);
    expect(checkCorporateActionAlertsMock).not.toHaveBeenCalled();
  });
});

describe("/api/admin/db-health POST requires an admin", () => {
  const req = () => jsonPost("http://localhost/api/admin/db-health", { action: "flush_prices" });

  it("401 unauthenticated and does not flush", async () => {
    authMock.mockResolvedValue(null);
    const res = await dbHealthPOST(req());
    expect(res.status).toBe(401);
    expect(flushDailyPricesToDbMock).not.toHaveBeenCalled();
  });

  it("403 non-admin and does not flush", async () => {
    authMock.mockResolvedValue(USER);
    const res = await dbHealthPOST(req());
    expect(res.status).toBe(403);
    expect(flushDailyPricesToDbMock).not.toHaveBeenCalled();
  });

  it("admin keeps the existing flush behavior", async () => {
    authMock.mockResolvedValue(ADMIN);
    const res = await dbHealthPOST(req());
    expect(res.status).toBe(200);
    expect(flushDailyPricesToDbMock).toHaveBeenCalledTimes(1);
  });
});

describe("/api/admin/db-usage GET requires an admin", () => {
  it("401 unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await dbUsageGET();
    expect(res.status).toBe(401);
  });

  it("403 non-admin", async () => {
    authMock.mockResolvedValue(USER);
    const res = await dbUsageGET();
    expect(res.status).toBe(403);
  });

  it("admin keeps the existing usage response", async () => {
    authMock.mockResolvedValue(ADMIN);
    const res = await dbUsageGET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.total).toBe(7);
  });
});

describe("/api/admin/nse/results-comparison GET is admin-only", () => {
  const req = () =>
    new Request("http://localhost/api/admin/nse/results-comparison?symbol=ITC");

  it("401 unauthenticated and makes no NSE call", async () => {
    authMock.mockResolvedValue(null);
    const res = await resultsComparisonGET(req());
    expect(res.status).toBe(401);
    expect(getFinancialResultsComparisonMock).not.toHaveBeenCalled();
  });

  it("403 non-admin and makes no NSE call", async () => {
    authMock.mockResolvedValue(USER);
    const res = await resultsComparisonGET(req());
    expect(res.status).toBe(403);
    expect(getFinancialResultsComparisonMock).not.toHaveBeenCalled();
  });

  it("admin fetches the comparison (existing behavior)", async () => {
    authMock.mockResolvedValue(ADMIN);
    const res = await resultsComparisonGET(req());
    expect(res.status).toBe(200);
    expect(getFinancialResultsComparisonMock).toHaveBeenCalledWith("ITC", null);
  });
});
