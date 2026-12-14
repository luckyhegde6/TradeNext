/* @jest-environment node */

/**
 * Spec 55 T8 — admin market-scan API.
 *
 * Contract under test:
 *  - admin auth (401 unauthenticated, 403 non-admin) before any DB work;
 *  - GET returns bounded latest slots with items, optional date/slot filters,
 *    and rejects malformed query values with 400;
 *  - POST is a Zod-validated union: unknown actions, empty symbols, a missing
 *    confirm flag or an empty reason are 400;
 *  - run_now only ENQUEUES a `market_scan` worker task (202 {queued,taskId}) —
 *    the scan never runs in the HTTP request;
 *  - add/post delegate to the posting service and map a missing slot to 404.
 */

import { GET, POST } from "@/app/api/admin/market-scan/route";
import { auth } from "@/lib/auth";
import { db8 } from "@/lib/prisma";
import { spawnRegularTask } from "@/lib/services/worker/task-orchestrator";
import { createAuditLog } from "@/lib/audit";
import {
  addScanItemsToRecommendations,
  MarketScanNotFoundError,
  postScanItems,
} from "@/lib/services/market-scan/posting";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@/lib/prisma", () => {
  const chain: Record<string, jest.Mock> = {};
  for (const method of ["where", "include", "orderBy", "limit"]) {
    chain[method] = jest.fn(() => chain);
  }
  chain.all = jest.fn();
  return { db8: { orm: { public: { MarketScanSlot: chain } } } };
});

jest.mock("@/lib/services/worker/task-orchestrator", () => ({ spawnRegularTask: jest.fn() }));
jest.mock("@/lib/audit", () => ({ createAuditLog: jest.fn() }));
jest.mock("@/lib/services/market-scan/posting", () => ({
  addScanItemsToRecommendations: jest.fn(),
  postScanItems: jest.fn(),
  MarketScanNotFoundError: class MarketScanNotFoundError extends Error {},
}));

const slotModel = (db8 as unknown as { orm: { public: { MarketScanSlot: Record<string, jest.Mock> } } })
  .orm.public.MarketScanSlot;
const spawn = spawnRegularTask as jest.Mock;
const audit = createAuditLog as jest.Mock;
const add = addScanItemsToRecommendations as jest.Mock;
const post = postScanItems as jest.Mock;

const adminSession = { user: { id: "7", email: "admin@tradenext6.app", role: "admin" } };

const getReq = (qs = "") => new Request(`http://localhost/api/admin/market-scan${qs}`) as never;
const postReq = (body: unknown) =>
  new Request("http://localhost/api/admin/market-scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue(adminSession);
  slotModel.all.mockResolvedValue([]);
  spawn.mockResolvedValue({ id: "task-1" });
  audit.mockResolvedValue(null);
  add.mockResolvedValue({ outcomes: [] });
  post.mockResolvedValue({ runId: null, telegramSent: 0, outcomes: [] });
});

describe("auth", () => {
  it("GET rejects unauthenticated with 401 and never touches the DB", async () => {
    (auth as jest.Mock).mockResolvedValue(null);
    const res = await GET(getReq());
    expect(res.status).toBe(401);
    expect(slotModel.all).not.toHaveBeenCalled();
  });

  it("GET rejects non-admin with 403", async () => {
    (auth as jest.Mock).mockResolvedValue({ user: { id: "2", role: "user" } });
    const res = await GET(getReq());
    expect(res.status).toBe(403);
    expect(slotModel.all).not.toHaveBeenCalled();
  });

  it("POST rejects unauthenticated with 401 before validation", async () => {
    (auth as jest.Mock).mockResolvedValue(null);
    const res = await POST(postReq({ action: "run_now" }));
    expect(res.status).toBe(401);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/market-scan", () => {
  it("returns the latest slots with items, bounded to 3", async () => {
    slotModel.all.mockResolvedValue([
      { id: "slot-1", tradingDate: "2026-12-13", slot: "09:30", status: "ok", items: [] },
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.slots).toHaveLength(1);
    expect(slotModel.limit).toHaveBeenCalledWith(3);
  });

  it("applies optional date and slot filters", async () => {
    const res = await GET(getReq("?date=2026-12-13&slot=12:30"));
    expect(res.status).toBe(200);
    expect(slotModel.where).toHaveBeenCalledWith({ tradingDate: "2026-12-13", slot: "12:30" });
  });

  it("rejects a malformed date with 400", async () => {
    const res = await GET(getReq("?date=13-12-2026"));
    expect(res.status).toBe(400);
    expect(slotModel.all).not.toHaveBeenCalled();
  });

  it("rejects an unknown slot with 400", async () => {
    const res = await GET(getReq("?slot=10:00"));
    expect(res.status).toBe(400);
    expect(slotModel.all).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/market-scan", () => {
  it("rejects an unknown action with 400", async () => {
    const res = await POST(postReq({ action: "delete_everything" }));
    expect(res.status).toBe(400);
  });

  it("rejects a post without confirm:true", async () => {
    const res = await POST(postReq({ action: "post", slotId: "slot-1", symbols: ["TCS"], reason: "x" }));
    expect(res.status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it("rejects a post with an empty reason", async () => {
    const res = await POST(
      postReq({ action: "post", slotId: "slot-1", symbols: ["TCS"], reason: "   ", confirm: true }),
    );
    expect(res.status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it("rejects empty symbols", async () => {
    const res = await POST(
      postReq({ action: "add_to_recommendations", slotId: "slot-1", symbols: [] }),
    );
    expect(res.status).toBe(400);
    expect(add).not.toHaveBeenCalled();
  });

  it("run_now enqueues a market_scan worker task and returns 202 without running the scan", async () => {
    const res = await POST(postReq({ action: "run_now" }));
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toEqual({ queued: true, taskId: "task-1" });
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ taskType: "market_scan", triggeredBy: "system", createdBy: 7 }),
    );
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("add_to_recommendations normalizes symbols and delegates to the posting service", async () => {
    const res = await POST(
      postReq({ action: "add_to_recommendations", slotId: "slot-1", symbols: [" tcs ", "TCS", "infy"] }),
    );

    expect(res.status).toBe(200);
    expect(add).toHaveBeenCalledWith({
      slotId: "slot-1",
      symbols: ["TCS", "INFY"],
      adminId: 7,
      adminEmail: "admin@tradenext6.app",
    });
  });

  it("post passes the confirmed reason through and returns per-symbol outcomes", async () => {
    post.mockResolvedValue({
      runId: "run-1",
      telegramSent: 2,
      outcomes: [{ symbol: "TCS", status: "posted", message: "Posted" }],
    });

    const res = await POST(
      postReq({ action: "post", slotId: "slot-1", symbols: ["TCS"], reason: "Breakout", confirm: true }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(post).toHaveBeenCalledWith({
      slotId: "slot-1",
      symbols: ["TCS"],
      reason: "Breakout",
      adminId: 7,
      adminEmail: "admin@tradenext6.app",
    });
    expect(body).toEqual(
      expect.objectContaining({
        success: true,
        runId: "run-1",
        telegramSent: 2,
        outcomes: [expect.objectContaining({ symbol: "TCS", status: "posted" })],
      }),
    );
  });

  it("maps an unknown slot to 404", async () => {
    post.mockRejectedValue(new MarketScanNotFoundError("Scan slot not found"));

    const res = await POST(
      postReq({ action: "post", slotId: "missing", symbols: ["TCS"], reason: "x", confirm: true }),
    );

    expect(res.status).toBe(404);
  });

  it("maps an unexpected failure to a safe 500", async () => {
    add.mockRejectedValue(new Error("db exploded internally"));

    const res = await POST(
      postReq({ action: "add_to_recommendations", slotId: "slot-1", symbols: ["TCS"] }),
    );
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.error).not.toContain("db exploded internally");
  });
});
