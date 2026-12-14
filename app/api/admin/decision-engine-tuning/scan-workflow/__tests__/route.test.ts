/* @jest-environment node */

// Spec 56: Scan Workflow admin route.
// Chartink/DB/backtest/Telegram/audit are mocked: the unified source chain is a
// jest mock, persistence runs for real against the Prisma-8 facade over legacy
// delegate mocks.

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));

jest.mock("@/lib/prisma", () => {
  const { makePrisma8Mock } = require("@/lib/__tests__/helpers/prisma8Mock");
  const mock = makePrisma8Mock({
    chartinkScreener: { upsert: jest.fn(), update: jest.fn(), findMany: jest.fn() },
    chartinkScreenerRun: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
    chartinkScreenerResult: {
      createMany: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
    stockRecommendation: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    dailyRecommendationRun: { create: jest.fn() },
    dailyRecommendationStock: { create: jest.fn() },
  });
  return { __esModule: true, default: mock, db8: mock };
});

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@/lib/services/chartinkUnifiedScreenerService", () => ({
  runChartinkScreenerById: jest.fn(),
}));

jest.mock("@/lib/services/backtestDataService", () => ({
  getBacktestData: jest.fn(),
}));

jest.mock("@/lib/services/telegramBotService", () => ({
  broadcastToSubscribers: jest.fn(),
}));

jest.mock("@/lib/audit", () => ({
  createAuditLog: jest.fn(),
}));

import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { runChartinkScreenerById } from "@/lib/services/chartinkUnifiedScreenerService";
import { getBacktestData } from "@/lib/services/backtestDataService";
import { broadcastToSubscribers } from "@/lib/services/telegramBotService";
import { createAuditLog } from "@/lib/audit";
import { GET, POST } from "@/app/api/admin/decision-engine-tuning/scan-workflow/route";

const authMock = auth as jest.Mock;
const unifiedMock = runChartinkScreenerById as jest.Mock;
const backtestMock = getBacktestData as jest.Mock;
const telegramMock = broadcastToSubscribers as jest.Mock;
const auditMock = createAuditLog as jest.Mock;

const prismaMock = prisma as unknown as {
  chartinkScreener: { upsert: jest.Mock; update: jest.Mock; findMany: jest.Mock };
  chartinkScreenerRun: { create: jest.Mock; update: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock };
  chartinkScreenerResult: { createMany: jest.Mock; findMany: jest.Mock; update: jest.Mock };
  stockRecommendation: { findFirst: jest.Mock; create: jest.Mock; update: jest.Mock };
  dailyRecommendationRun: { create: jest.Mock };
  dailyRecommendationStock: { create: jest.Mock };
};

const BASE = "http://localhost/api/admin/decision-engine-tuning/scan-workflow";

const MONDAY_10AM_IST = new Date("2026-12-14T10:00:00+05:30");
const MONDAY_3PM_IST = new Date("2026-12-14T15:15:00+05:30");
const SUNDAY_3PM_IST = new Date("2026-12-13T15:15:00+05:30");

function post(body: unknown): Request {
  return new Request(BASE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function setClock(date: Date) {
  jest.setSystemTime(date);
}

/** 20 chronological daily bars (ready-prediction minimum). */
function dailyBars(n = 20) {
  return Array.from({ length: n }, (_, i) => ({
    timestamp: Date.UTC(2026, 10, 1) + i * 86_400_000,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100 + i,
    volume: 1000,
  }));
}

const READY_PREDICTION = {
  status: "ready",
  recommendation: "BUY",
  targetPrice: 110,
  stopLoss: 95,
  confidence: 55,
  analysisMode: "Prediction Targets",
  price: 100,
};

let runSeq = 0;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
  setClock(MONDAY_3PM_IST);
  runSeq = 0;

  authMock.mockResolvedValue({ user: { id: "1", role: "admin", email: "admin@tradenext6.app" } });
  unifiedMock.mockResolvedValue({
    template: { id: "decision-engines.swing-buy", name: "ENGINE_SWING_BUY" },
    source: "chartink_live",
    stocks: [
      { nse_script_code: "TCS", name: "Tata Consultancy", close: 4100.5, change: 1.25, pChange: 1.25, volume: 1200 },
    ],
  });

  prismaMock.chartinkScreener.upsert.mockResolvedValue({});
  prismaMock.chartinkScreener.update.mockResolvedValue({});
  prismaMock.chartinkScreener.findMany.mockResolvedValue([]);
  prismaMock.chartinkScreenerRun.create.mockImplementation(() =>
    Promise.resolve({ id: `run-${++runSeq}` }),
  );
  prismaMock.chartinkScreenerRun.update.mockResolvedValue({});
  prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(null);
  prismaMock.chartinkScreenerRun.findMany.mockResolvedValue([]);
  prismaMock.chartinkScreenerResult.createMany.mockResolvedValue({ count: 0 });
  prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([]);
  prismaMock.chartinkScreenerResult.update.mockResolvedValue({});

  prismaMock.stockRecommendation.findFirst.mockResolvedValue(null);
  prismaMock.stockRecommendation.create.mockResolvedValue({ id: "rec-1" });
  prismaMock.stockRecommendation.update.mockResolvedValue({});
  prismaMock.dailyRecommendationRun.create.mockResolvedValue({ id: "daily-1" });
  prismaMock.dailyRecommendationStock.create.mockResolvedValue({});

  backtestMock.mockResolvedValue({ ohlcv: [] });
  telegramMock.mockResolvedValue(3);
  auditMock.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.useRealTimers();
});

describe("admin auth", () => {
  it("returns 401 when unauthenticated for GET and POST", async () => {
    authMock.mockResolvedValue(null);
    expect((await GET(new Request(BASE))).status).toBe(401);
    expect((await POST(post({ action: "run", engineIds: ["decision-engines.swing-buy"] }))).status).toBe(401);
  });

  it("returns 403 for a non-admin", async () => {
    authMock.mockResolvedValue({ user: { id: "2", role: "user" } });
    expect((await GET(new Request(BASE))).status).toBe(403);
    expect((await POST(post({ action: "run", engineIds: ["decision-engines.swing-buy"] }))).status).toBe(403);
  });
});

describe("GET engines", () => {
  it("returns the four engine templates with their market guard and recent runs", async () => {
    prismaMock.chartinkScreenerRun.findMany.mockImplementation(
      (args: { where?: { results?: { some?: { screenerId?: string } } } }) => {
        const screenerId = args?.where?.results?.some?.screenerId;
        if (screenerId === "decision-engines.intraday-short") {
          return Promise.resolve([
            {
              id: "run-short",
              status: "completed",
              startedAt: new Date("2026-12-14T04:10:00.000Z"),
              finishedAt: new Date("2026-12-14T04:11:00.000Z"),
              screenersRun: 1,
              rowsInserted: 2,
              error: null,
            },
          ]);
        }
        return Promise.resolve([]);
      },
    );

    const res = await GET(new Request(BASE));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.engines).toHaveLength(4);

    const byName = Object.fromEntries(
      body.data.engines.map((e: { name: string }) => [e.name, e]),
    ) as Record<string, any>;

    expect(byName.ENGINE_SWING_BUY).toMatchObject({
      id: "decision-engines.swing-buy",
      hasClause: true,
      marketGuard: { windowLabel: "09:30–10:00 or 15:00–15:30 IST", allowedNow: true, reason: null },
    });
    expect(byName.ENGINE_INTRADAY_SHORT.recentRuns[0]).toMatchObject({
      id: "run-short",
      status: "completed",
      counts: { screeners: 1, rows: 2 },
    });
    expect(byName.ENGINE_INTRADAY_SHORT.marketGuard.allowedNow).toBe(false);
    expect(byName.ENGINE_INTRADAY_SHORT.marketGuard.reason).toContain("09:30–11:30");
  });

  it("marks Intraday SHORT open at 10:00 IST and Swing SELL closed", async () => {
    setClock(MONDAY_10AM_IST);
    const body = await (await GET(new Request(BASE))).json();
    const byName = Object.fromEntries(
      body.data.engines.map((e: { name: string }) => [e.name, e]),
    ) as Record<string, any>;
    expect(byName.ENGINE_INTRADAY_SHORT.marketGuard.allowedNow).toBe(true);
    expect(byName.ENGINE_SWING_SELL.marketGuard.allowedNow).toBe(false);
  });
});

describe("GET run drilldown", () => {
  const runRow = {
    id: "run-1",
    status: "completed",
    startedAt: new Date("2026-12-14T09:45:00.000Z"),
    finishedAt: new Date("2026-12-14T09:46:00.000Z"),
    screenersRun: 1,
    rowsInserted: 1,
    error: null,
  };

  it("returns the run summary and per-symbol rows with numeric prices", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([
      {
        id: "res-1",
        screenerId: "decision-engines.swing-buy",
        symbol: "TCS",
        name: "Tata Consultancy",
        close: "4100.500000",
        changePercent: "1.2500",
        volume: "1200.000000",
        capturedAt: new Date("2026-12-14T09:45:00.000Z"),
        raw: { source: "chartink_live" },
      },
    ]);

    const res = await GET(new Request(`${BASE}?runId=run-1`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.run).toMatchObject({ id: "run-1", status: "completed", counts: { screeners: 1, rows: 1 } });
    expect(body.data.results).toEqual([
      {
        id: "res-1",
        screenerId: "decision-engines.swing-buy",
        symbol: "TCS",
        name: "Tata Consultancy",
        close: 4100.5,
        changePercent: 1.25,
        volume: 1200,
        capturedAt: "2026-12-14T09:45:00.000Z",
        prediction: null,
        publishedAt: null,
      },
    ]);
  });

  it("exposes the persisted prediction and publish flag from raw", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([
      {
        id: "res-1",
        screenerId: "decision-engines.swing-buy",
        symbol: "TCS",
        name: null,
        close: "100",
        changePercent: null,
        volume: null,
        capturedAt: null,
        raw: { prediction: READY_PREDICTION, publishedAt: "2026-12-14T10:00:00.000Z" },
      },
    ]);

    const body = await (await GET(new Request(`${BASE}?runId=run-1`))).json();
    expect(body.data.results[0]).toMatchObject({
      prediction: { status: "ready", recommendation: "BUY", targetPrice: 110, stopLoss: 95 },
      publishedAt: "2026-12-14T10:00:00.000Z",
    });
  });

  it("returns 404 for an unknown run", async () => {
    const res = await GET(new Request(`${BASE}?runId=missing`));
    expect(res.status).toBe(404);
  });

  it("loads the latest run for an engine with ?engine=", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([]);

    const res = await GET(new Request(`${BASE}?engine=decision-engines.swing-buy`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.run.id).toBe("run-1");
    expect(prismaMock.chartinkScreenerRun.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { results: { some: { screenerId: "decision-engines.swing-buy" } } },
        orderBy: { startedAt: "desc" },
      }),
    );
  });

  it("returns an explicit empty payload when the engine has no run", async () => {
    const body = await (await GET(new Request(`${BASE}?engine=decision-engines.swing-buy`))).json();
    expect(body).toEqual({ success: true, data: null });
  });
});

describe("POST validation", () => {
  it.each([
    ["missing action", { engineIds: ["decision-engines.swing-buy"] }],
    ["empty engine list", { action: "run", engineIds: [] }],
    ["too many engines", { action: "run", engineIds: ["a", "b", "c", "d", "e"] }],
    ["unknown action", { action: "stop", engineIds: ["decision-engines.swing-buy"] }],
    [
      "an explicit force field",
      { action: "run", engineIds: ["decision-engines.swing-buy"], force: true },
    ],
    ["predict without runId", { action: "predict", symbols: ["TCS"] }],
    ["predict without symbols", { action: "predict", runId: "run-1", symbols: [] }],
    [
      "predict over 50 symbols",
      { action: "predict", runId: "run-1", symbols: Array.from({ length: 51 }, (_, i) => `S${i}`) },
    ],
    [
      "publish without confirm",
      { action: "publish", runId: "run-1", symbols: ["TCS"], reason: "test" },
    ],
    [
      "publish with confirm false",
      { action: "publish", runId: "run-1", symbols: ["TCS"], reason: "test", confirm: false },
    ],
    [
      "publish with an empty reason",
      { action: "publish", runId: "run-1", symbols: ["TCS"], reason: "  ", confirm: true },
    ],
    [
      "publish with a force field",
      { action: "publish", runId: "run-1", symbols: ["TCS"], reason: "test", confirm: true, force: true },
    ],
  ])("rejects %s with 400", async (_label, body) => {
    const res = await POST(post(body));
    expect(res.status).toBe(400);
    expect(unifiedMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown engine id with 400 and runs nothing", async () => {
    const res = await POST(post({ action: "run", engineIds: ["decision-engines.nope"] }));
    expect(res.status).toBe(400);
    expect(unifiedMock).not.toHaveBeenCalled();
  });
});

describe("POST time-window guard", () => {
  it("rejects Swing SELL at 10:00 IST with a clear reason and no scan", async () => {
    setClock(MONDAY_10AM_IST);
    const res = await POST(post({ action: "run", engineIds: ["decision-engines.swing-sell"] }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.outcomes[0]).toMatchObject({
      engineId: "decision-engines.swing-sell",
      status: "rejected",
      runId: null,
      count: 0,
    });
    expect(body.data.outcomes[0].error).toContain("15:00–15:30");
    expect(unifiedMock).not.toHaveBeenCalled();
    expect(prismaMock.chartinkScreenerRun.create).not.toHaveBeenCalled();
  });

  it("rejects Intraday SHORT at 11:31 IST and allows it at 11:29 IST", async () => {
    setClock(new Date("2026-12-14T11:31:00+05:30"));
    const rejected = await (await POST(post({ action: "run", engineIds: ["decision-engines.intraday-short"] }))).json();
    expect(rejected.data.outcomes[0].status).toBe("rejected");
    expect(unifiedMock).not.toHaveBeenCalled();

    setClock(new Date("2026-12-14T11:29:00+05:30"));
    const allowed = await (await POST(post({ action: "run", engineIds: ["decision-engines.intraday-short"] }))).json();
    expect(allowed.data.outcomes[0].status).toBe("completed");
    expect(unifiedMock).toHaveBeenCalledTimes(1);
  });

  it("rejects any engine on a weekend", async () => {
    setClock(SUNDAY_3PM_IST);
    const body = await (await POST(post({ action: "run", engineIds: ["decision-engines.swing-buy"] }))).json();
    expect(body.data.outcomes[0].status).toBe("rejected");
    expect(body.data.outcomes[0].error).toContain("Sunday");
    expect(unifiedMock).not.toHaveBeenCalled();
  });
});

describe("POST run", () => {
  it("runs the engine through the unified chain and persists the run + results", async () => {
    unifiedMock.mockResolvedValue({
      template: { id: "decision-engines.intraday-short", name: "ENGINE_INTRADAY_SHORT" },
      source: "chartink_live",
      stocks: [
        { nse_script_code: "TATAPOWER", name: "Tata Power", close: 412.5, change: 1.2, pChange: 1.2, volume: 1000 },
        { nse_script_code: "BEL", name: "Bharat Electronics", close: 298.1, change: -0.5, pChange: -0.5, volume: 2000 },
      ],
    });

    setClock(MONDAY_10AM_IST);
    const res = await POST(post({ action: "run", engineIds: ["decision-engines.intraday-short"] }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const outcome = body.data.outcomes[0];

    expect(outcome).toMatchObject({
      engineId: "decision-engines.intraday-short",
      status: "completed",
      runId: "run-1",
      count: 2,
      source: "chartink_live",
      warning: null,
    });
    expect(outcome.symbols).toEqual([
      { symbol: "TATAPOWER", close: 412.5, changePercent: 1.2 },
      { symbol: "BEL", close: 298.1, changePercent: -0.5 },
    ]);

    expect(unifiedMock).toHaveBeenCalledWith("decision-engines.intraday-short", {
      forceRefresh: true,
      tvFallbackLimit: 100,
    });
    expect(prismaMock.chartinkScreener.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          id: "decision-engines.intraday-short",
          categoryName: "Decision Engine Scans",
        }),
      }),
    );
    expect(prismaMock.chartinkScreenerRun.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.chartinkScreenerResult.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ runId: "run-1", screenerId: "decision-engines.intraday-short", symbol: "TATAPOWER" }),
          expect.objectContaining({ runId: "run-1", screenerId: "decision-engines.intraday-short", symbol: "BEL" }),
        ]),
      }),
    );
    expect(prismaMock.chartinkScreenerRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "run-1" },
        data: expect.objectContaining({ status: "completed", screenersRun: 1, rowsInserted: 2 }),
      }),
    );
  });

  it("surfaces the TradingView fallback source and the HTTP 419 hint", async () => {
    unifiedMock.mockResolvedValue({
      template: { id: "decision-engines.swing-buy", name: "ENGINE_SWING_BUY" },
      source: "tradingview",
      stocks: [{ nse_script_code: "INFY", name: "Infosys", close: 1500, change: 0.8, pChange: 0.8, volume: 900 }],
    });

    const body = await (await POST(post({ action: "run", engineIds: ["decision-engines.swing-buy"] }))).json();
    const outcome = body.data.outcomes[0];
    expect(outcome.status).toBe("completed");
    expect(outcome.source).toBe("tradingview");
    expect(outcome.warning).toContain("TradingView fallback");
    expect(outcome.warning).toContain("HTTP 419");
    expect(prismaMock.chartinkScreenerRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: expect.stringContaining("419") }) }),
    );
  });

  it("marks the run failed and shows the error when the chain returns nothing", async () => {
    unifiedMock.mockResolvedValue({
      template: { id: "decision-engines.swing-buy", name: "ENGINE_SWING_BUY" },
      source: "tradingview",
      stocks: [],
      warning: "TV fallback failed: rate limited",
    });

    const body = await (await POST(post({ action: "run", engineIds: ["decision-engines.swing-buy"] }))).json();
    const outcome = body.data.outcomes[0];
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toBe("TV fallback failed: rate limited");
    expect(outcome.count).toBe(0);
    expect(outcome.symbols).toEqual([]);
    expect(prismaMock.chartinkScreenerResult.createMany).not.toHaveBeenCalled();
    expect(prismaMock.chartinkScreenerRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "run-1" },
        data: expect.objectContaining({ status: "failed", error: "TV fallback failed: rate limited" }),
      }),
    );
  });

  it("shows the engine error when the Chartink call throws (HTTP 419)", async () => {
    unifiedMock.mockRejectedValue(new Error("Chartink scan HTTP 419"));

    const body = await (await POST(post({ action: "run", engineIds: ["decision-engines.swing-buy"] }))).json();
    const outcome = body.data.outcomes[0];
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toBe("Chartink scan HTTP 419");
    expect(prismaMock.chartinkScreenerRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "failed", error: "Chartink scan HTTP 419" }),
      }),
    );
  });
});

describe("POST predict", () => {
  const runRow = { id: "run-1", status: "completed" };

  function resultRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "res-1",
      screenerId: "decision-engines.swing-buy",
      symbol: "TCS",
      name: "Tata Consultancy",
      close: "4100.5",
      changePercent: "1.25",
      raw: { source: "chartink_live" },
      ...overrides,
    };
  }

  it("predicts ready targets from 20d bars and persists them on raw", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([resultRow()]);
    backtestMock.mockResolvedValue({ ohlcv: dailyBars() });

    const res = await POST(post({ action: "predict", runId: "run-1", symbols: ["TCS"] }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const outcome = body.data.outcomes[0];

    expect(outcome).toMatchObject({
      symbol: "TCS",
      status: "ready",
      recommendation: "BUY",
      analysisMode: "Prediction Targets",
      price: 4100.5,
    });
    expect(outcome.targetPrice).toBeGreaterThan(4100.5);
    expect(outcome.stopLoss).toBeLessThan(4100.5);
    expect(outcome.confidence).toBeGreaterThanOrEqual(40);
    expect(outcome.confidence).toBeLessThanOrEqual(65);

    expect(backtestMock).toHaveBeenCalledWith("TCS", expect.any(String), expect.any(String));
    expect(prismaMock.chartinkScreenerResult.update).toHaveBeenCalledWith({
      where: { id: "res-1" },
      data: {
        raw: expect.objectContaining({
          source: "chartink_live",
          prediction: expect.objectContaining({ status: "ready", targetPrice: outcome.targetPrice }),
        }),
      },
    });
  });

  it("publishes SELL with a downside target and a stop above entry for the SELL engine", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([
      resultRow({ screenerId: "decision-engines.swing-sell", symbol: "INFY", close: "1500", changePercent: "-2" }),
    ]);
    backtestMock.mockResolvedValue({ ohlcv: dailyBars() });

    const body = await (await POST(post({ action: "predict", runId: "run-1", symbols: ["INFY"] }))).json();
    const outcome = body.data.outcomes[0];
    expect(outcome.status).toBe("ready");
    expect(outcome.recommendation).toBe("SELL");
    expect(outcome.targetPrice).toBeLessThan(1500);
    expect(outcome.stopLoss).toBeGreaterThan(1500);
  });

  it("degrades to a reduced quote proxy capped at 50 confidence when bars are missing", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([resultRow()]);
    backtestMock.mockResolvedValue({ ohlcv: [] });

    const body = await (await POST(post({ action: "predict", runId: "run-1", symbols: ["TCS"] }))).json();
    const outcome = body.data.outcomes[0];
    expect(outcome.status).toBe("reduced");
    expect(outcome.targetPrice).not.toBeNull();
    expect(outcome.stopLoss).not.toBeNull();
    expect(outcome.confidence).toBeLessThanOrEqual(50);
    expect(outcome.reason).toContain("capped confidence");
  });

  it("marks a symbol unavailable only when there is no price and no bar", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([resultRow({ close: null })]);
    backtestMock.mockResolvedValue({ ohlcv: [] });

    const body = await (await POST(post({ action: "predict", runId: "run-1", symbols: ["TCS"] }))).json();
    const outcome = body.data.outcomes[0];
    expect(outcome).toMatchObject({
      status: "unavailable",
      targetPrice: null,
      stopLoss: null,
      confidence: null,
    });
  });

  it("reports a requested symbol that is not in the run", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    const body = await (await POST(post({ action: "predict", runId: "run-1", symbols: ["NOPE"] }))).json();
    expect(body.data.outcomes[0]).toMatchObject({
      symbol: "NOPE",
      status: "unavailable",
      reason: "Not in this run",
    });
  });

  it("returns 404 for an unknown run", async () => {
    const res = await POST(post({ action: "predict", runId: "missing", symbols: ["TCS"] }));
    expect(res.status).toBe(404);
  });
});

describe("POST publish", () => {
  const runRow = { id: "run-1", status: "completed" };

  function predictedRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "res-1",
      screenerId: "decision-engines.swing-buy",
      symbol: "TCS",
      name: "Tata Consultancy",
      close: "100",
      changePercent: "1.5",
      raw: { prediction: READY_PREDICTION },
      ...overrides,
    };
  }

  it("publishes predicted rows once: recommendation, one admin_scan run, one broadcast, audit", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([predictedRow()]);

    const res = await POST(
      post({ action: "publish", runId: "run-1", symbols: ["TCS"], reason: "Strong setup", confirm: true }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.data).toMatchObject({ runId: "daily-1", telegramSent: 3 });
    expect(body.data.outcomes[0]).toMatchObject({
      symbol: "TCS",
      status: "published",
      recommendationId: "rec-1",
    });

    expect(prismaMock.stockRecommendation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        symbol: "TCS",
        recommendation: "BUY",
        targetPrice: "110.00",
        isActive: true,
        createdBy: 1,
      }),
    });
    expect(prismaMock.dailyRecommendationRun.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.dailyRecommendationRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        triggeredBy: "admin_scan",
        status: "completed",
        aiProcessed: 1,
        metadata: expect.objectContaining({ scanRunId: "run-1", reason: "Strong setup" }),
      }),
    });
    expect(prismaMock.dailyRecommendationStock.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.dailyRecommendationStock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        runId: "daily-1",
        symbol: "TCS",
        aiRecommendation: "BUY",
        targetPrice: 110,
        stopLoss: 95,
        analysisMode: "Prediction Targets",
      }),
    });
    expect(telegramMock).toHaveBeenCalledTimes(1);
    expect(telegramMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("TCS"),
      expect.objectContaining({ notificationType: "decision_engine_scan_post" }),
    );
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "RECOMMENDATION_BROADCAST",
        resource: "decision_engine_scan",
        resourceId: "run-1",
        metadata: expect.objectContaining({ action: "publish", dailyRunId: "daily-1", telegramSent: 3 }),
      }),
    );
    expect(prismaMock.chartinkScreenerResult.update).toHaveBeenCalledWith({
      where: { id: "res-1" },
      data: {
        raw: expect.objectContaining({
          publishedRunId: "daily-1",
          publishedAt: expect.any(String),
        }),
      },
    });
  });

  it("is idempotent: an already published row is skipped and nothing is sent", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([
      predictedRow({ raw: { prediction: READY_PREDICTION, publishedAt: "2026-12-14T10:00:00.000Z" } }),
    ]);

    const body = await (
      await POST(post({ action: "publish", runId: "run-1", symbols: ["TCS"], reason: "retry", confirm: true }))
    ).json();

    expect(body.data).toMatchObject({ runId: null, telegramSent: 0 });
    expect(body.data.outcomes[0]).toMatchObject({ status: "skipped", message: "Already published" });
    expect(prismaMock.dailyRecommendationRun.create).not.toHaveBeenCalled();
    expect(telegramMock).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("skips rows with no prediction target", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([predictedRow({ raw: {} })]);

    const body = await (
      await POST(post({ action: "publish", runId: "run-1", symbols: ["TCS"], reason: "x", confirm: true }))
    ).json();
    expect(body.data.outcomes[0]).toMatchObject({ status: "skipped", message: "No prediction target" });
    expect(telegramMock).not.toHaveBeenCalled();
  });

  it("does not publish an unavailable prediction", async () => {
    prismaMock.chartinkScreenerRun.findFirst.mockResolvedValue(runRow);
    prismaMock.chartinkScreenerResult.findMany.mockResolvedValue([
      predictedRow({
        raw: {
          prediction: {
            ...READY_PREDICTION,
            status: "unavailable",
            targetPrice: null,
            stopLoss: null,
            confidence: null,
          },
        },
      }),
    ]);

    const body = await (
      await POST(post({ action: "publish", runId: "run-1", symbols: ["TCS"], reason: "x", confirm: true }))
    ).json();
    expect(body.data.outcomes[0]).toMatchObject({ status: "skipped", message: "No prediction target" });
    expect(prismaMock.dailyRecommendationRun.create).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown run", async () => {
    const res = await POST(
      post({ action: "publish", runId: "missing", symbols: ["TCS"], reason: "x", confirm: true }),
    );
    expect(res.status).toBe(404);
  });
});
