/* @jest-environment node */

/**
 * Spec 55 T8 — market scan posting service.
 *
 * Contract under test (DB + Telegram + audit fully mocked):
 *  - add_to_recommendations upserts ONE active StockRecommendation per symbol
 *    (target from the scan item, analysis naming the slot), marks items added.
 *  - post writes the public surface (StockRecommendation), ONE manual
 *    DailyRecommendationRun (triggeredBy "admin_scan") + deduped
 *    DailyRecommendationStock rows, sends ONE Telegram broadcast, marks items
 *    posted and audits the action.
 *  - duplicate posts are skipped: never a second run, never a second send.
 */

import {
  addScanItemsToRecommendations,
  buildScanBroadcast,
  MarketScanNotFoundError,
  postScanItems,
} from "@/lib/services/market-scan/posting";
import { db8 } from "@/lib/prisma";
import { broadcastToSubscribers } from "@/lib/services/telegramBotService";
import { createAuditLog } from "@/lib/audit";

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@/lib/services/telegramBotService", () => ({ broadcastToSubscribers: jest.fn() }));
jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn() }));

jest.mock("@/lib/prisma", () => {
  const chainable = () => {
    const chain: Record<string, jest.Mock> = {};
    for (const method of ["where", "orderBy", "include", "limit"]) {
      chain[method] = jest.fn(() => chain);
    }
    for (const method of ["first", "all", "update", "updateAll", "create"]) {
      chain[method] = jest.fn();
    }
    return chain;
  };
  return {
    db8: {
      orm: {
        public: {
          MarketScanSlot: chainable(),
          MarketScanItem: chainable(),
          StockRecommendation: chainable(),
          DailyRecommendationRun: chainable(),
          DailyRecommendationStock: chainable(),
        },
      },
      transaction: jest.fn(),
    },
  };
});

type Models = Record<string, Record<string, jest.Mock>>;
const models = (db8 as unknown as { orm: { public: Models } }).orm.public;
const transaction = (db8 as unknown as { transaction: jest.Mock }).transaction;
const slotModel = models.MarketScanSlot;
const itemModel = models.MarketScanItem;
const recModel = models.StockRecommendation;
const runModel = models.DailyRecommendationRun;
const stockModel = models.DailyRecommendationStock;
const broadcast = broadcastToSubscribers as jest.MockedFunction<typeof broadcastToSubscribers>;
const audit = createAuditLog as jest.MockedFunction<typeof createAuditLog>;

const SLOT = {
  id: "slot-1",
  tradingDate: "2026-12-13",
  slot: "09:30",
  status: "ok",
};

interface ItemOverrides {
  id?: string;
  symbol?: string;
  category?: string;
  ltp?: number | null;
  pChange?: number | null;
  predictionStatus?: string;
  recommendation?: string | null;
  targetPrice?: number | null;
  stopLoss?: number | null;
  confidence?: number | null;
  analysisMode?: string | null;
  added?: boolean;
  posted?: boolean;
}

function item(overrides: ItemOverrides = {}) {
  return {
    id: "item-1",
    slotId: "slot-1",
    symbol: "TCS",
    companyName: "Tata Consultancy Services",
    category: "gainers",
    ltp: 100,
    pChange: 2.5,
    predictionStatus: "ready",
    recommendation: "BUY",
    targetPrice: 110,
    stopLoss: 95,
    confidence: 60,
    analysisMode: "Prediction Targets",
    selected: false,
    added: false,
    posted: false,
    ...overrides,
  };
}

let items: ReturnType<typeof item>[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  items = [];
  transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({ orm: { public: models } }),
  );
  slotModel.first.mockResolvedValue(SLOT);
  itemModel.all.mockImplementation(async () => items);
  itemModel.updateAll.mockResolvedValue({ count: items.length });
  recModel.first.mockResolvedValue(null);
  recModel.create.mockResolvedValue({ id: "rec-1" });
  recModel.update.mockResolvedValue({ id: "rec-1" });
  runModel.create.mockResolvedValue({ id: "run-1" });
  stockModel.create.mockResolvedValue({ id: "ds-1" });
  broadcast.mockResolvedValue(3);
  audit.mockResolvedValue(null as never);
});

describe("addScanItemsToRecommendations", () => {
  it("creates an active StockRecommendation from the scan item and marks it added", async () => {
    items = [item({ symbol: "TCS", targetPrice: 4200, recommendation: "BUY" })];

    const result = await addScanItemsToRecommendations({
      slotId: "slot-1",
      symbols: ["TCS"],
      adminId: 7,
    });

    expect(recModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "TCS",
        recommendation: "BUY",
        targetPrice: "4200.00",
        isActive: true,
        createdBy: 7,
        analysis: expect.stringContaining("09:30"),
      }),
    );
    expect(itemModel.updateAll).toHaveBeenCalledWith({ added: true });
    expect(result.outcomes).toEqual([
      expect.objectContaining({ symbol: "TCS", status: "added", recommendationId: "rec-1" }),
    ]);
  });

  it("updates the existing active row instead of duplicating it", async () => {
    items = [item({ symbol: "TCS", targetPrice: 4200 })];
    recModel.first.mockResolvedValue({ id: "rec-existing" });

    const result = await addScanItemsToRecommendations({
      slotId: "slot-1",
      symbols: ["TCS"],
      adminId: 7,
    });

    expect(recModel.create).not.toHaveBeenCalled();
    expect(recModel.update).toHaveBeenCalledWith(
      expect.objectContaining({ targetPrice: "4200.00", isActive: true }),
    );
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ status: "added", recommendationId: "rec-existing" }),
    );
  });

  it("skips items without a prediction target (never posts an unlabeled target)", async () => {
    items = [item({ symbol: "TCS", predictionStatus: "unavailable", targetPrice: null })];

    const result = await addScanItemsToRecommendations({
      slotId: "slot-1",
      symbols: ["TCS"],
      adminId: 7,
    });

    expect(recModel.create).not.toHaveBeenCalled();
    expect(itemModel.updateAll).not.toHaveBeenCalled();
    expect(result.outcomes[0]).toEqual(expect.objectContaining({ status: "skipped" }));
  });

  it("reports symbols that are not in the slot", async () => {
    items = [];

    const result = await addScanItemsToRecommendations({
      slotId: "slot-1",
      symbols: ["NOPE"],
      adminId: 7,
    });

    expect(result.outcomes[0]).toEqual(expect.objectContaining({ symbol: "NOPE", status: "skipped" }));
  });
});

describe("postScanItems", () => {
  it("writes all three surfaces once, sends ONE broadcast, marks items posted and audits", async () => {
    items = [
      item({ id: "i1", symbol: "TCS", category: "gainers", targetPrice: 4200, confidence: 60 }),
      item({ id: "i2", symbol: "TCS", category: "most_active", targetPrice: 4210, confidence: 70 }),
      item({
        id: "i3",
        symbol: "INFY",
        category: "losers",
        recommendation: "SELL",
        targetPrice: 1400,
        stopLoss: 1500,
        confidence: 55,
      }),
    ];
    recModel.create.mockResolvedValueOnce({ id: "rec-1" }).mockResolvedValueOnce({ id: "rec-2" });

    const result = await postScanItems({
      slotId: "slot-1",
      symbols: ["TCS", "INFY"],
      reason: "Momentum + breakdown",
      adminId: 7,
    });

    // Public surface: one row per unique symbol, best item wins for TCS.
    expect(recModel.create).toHaveBeenCalledTimes(2);
    expect(recModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "TCS", targetPrice: "4210.00", isActive: true }),
    );
    expect(recModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "INFY", recommendation: "SELL", targetPrice: "1400.00" }),
    );

    // Today's Picks surface: exactly ONE manual run + deduped stocks, no tracker.
    expect(runModel.create).toHaveBeenCalledTimes(1);
    expect(runModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        triggeredBy: "admin_scan",
        status: "completed",
        uniqueStocks: 2,
        aiProcessed: 2,
      }),
    );
    expect(stockModel.create).toHaveBeenCalledTimes(2);
    const stockRows = stockModel.create.mock.calls.map((call) => call[0]);
    expect(stockRows.map((row) => row.symbol).sort()).toEqual(["INFY", "TCS"]);
    expect(stockRows[0]).toEqual(expect.objectContaining({ runId: "run-1", analysisMode: "Prediction Targets" }));
    expect(stockRows.every((row) => row.trackerId === undefined)).toBe(true);

    // Telegram: exactly one broadcast for the whole confirmed action.
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast.mock.calls[0][2]).toEqual(expect.objectContaining({ notificationType: "market_scan_post" }));

    // Ledger + audit.
    expect(itemModel.updateAll).toHaveBeenCalledWith({ posted: true });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toEqual(
      expect.objectContaining({ resource: "market_scan", resourceId: "slot-1" }),
    );

    expect(result.runId).toBe("run-1");
    expect(result.telegramSent).toBe(3);
    expect(result.outcomes.map((o) => o.status)).toEqual(["posted", "posted"]);
  });

  it("duplicate post is skipped: no second run, no second broadcast", async () => {
    items = [item({ symbol: "TCS", posted: true })];

    const result = await postScanItems({
      slotId: "slot-1",
      symbols: ["TCS"],
      reason: "Again",
      adminId: 7,
    });

    expect(runModel.create).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(result.runId).toBeNull();
    expect(result.telegramSent).toBe(0);
    expect(result.outcomes[0]).toEqual(expect.objectContaining({ status: "skipped" }));
  });

  it("posts only the not-yet-posted symbols in a mixed selection", async () => {
    items = [item({ symbol: "TCS", posted: true }), item({ id: "i2", symbol: "INFY" })];

    const result = await postScanItems({
      slotId: "slot-1",
      symbols: ["TCS", "INFY"],
      reason: "Mixed",
      adminId: 7,
    });

    expect(runModel.create).toHaveBeenCalledTimes(1);
    expect(runModel.create.mock.calls[0][0]).toEqual(expect.objectContaining({ uniqueStocks: 1 }));
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(result.outcomes.map((o) => o.status)).toEqual(["skipped", "posted"]);
  });

  it("never marks an item posted when it has no prediction target", async () => {
    items = [item({ symbol: "TCS", predictionStatus: "unavailable", targetPrice: null })];

    const result = await postScanItems({
      slotId: "slot-1",
      symbols: ["TCS"],
      reason: "No target",
      adminId: 7,
    });

    expect(itemModel.updateAll).not.toHaveBeenCalled();
    expect(runModel.create).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(result.outcomes[0]).toEqual(expect.objectContaining({ status: "skipped" }));
  });

  it("throws MarketScanNotFoundError for an unknown slot", async () => {
    slotModel.first.mockResolvedValue(null);

    await expect(
      postScanItems({ slotId: "missing", symbols: ["TCS"], reason: "x", adminId: 7 }),
    ).rejects.toBeInstanceOf(MarketScanNotFoundError);
  });
});

describe("buildScanBroadcast", () => {
  it("escapes admin-authored Markdown and bounds the message length", () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      item({ id: `i${i}`, symbol: `SYM${i}`, targetPrice: 100 + i }),
    );

    const message = buildScanBroadcast({
      slot: SLOT,
      reason: "Breakout_ *bold* [link](x)",
      items: many,
    });

    expect(message).toContain("Breakout\\_ \\*bold\\* \\[link\\]\\(x\\)");
    expect(message.length).toBeLessThanOrEqual(3500);
    expect(message).toContain("more");
  });
});
