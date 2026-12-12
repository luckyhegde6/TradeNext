/* @jest-environment node */

jest.mock("@/lib/auth", () => ({ __esModule: true, auth: jest.fn() }));

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: { orm: { public: { OutboundNotification: {} } } },
}));

jest.mock("@prisma/orm-postgres/orm-client", () => ({ __esModule: true, or: jest.fn() }));

const sqliteMock = {
  getOutboundNotifications: jest.fn(),
  countOutboundNotifications: jest.fn(),
};

jest.mock("@/lib/sqlite", () => ({
  __esModule: true,
  getSqliteFallback: jest.fn(() => sqliteMock),
}));

jest.mock("@/lib/audit", () => ({ __esModule: true, createAuditLog: jest.fn() }));

jest.mock("@/lib/services/telegramBotService", () => ({
  __esModule: true,
  sendAlertToUser: jest.fn(),
}));

jest.mock("@/lib/services/outboundNotificationService", () => ({
  __esModule: true,
  getOutboundNotificationById: jest.fn(),
  getOutboundNotifications: jest.fn(),
  updateOutboundNotificationStatus: jest.fn(),
}));

import { auth } from "@/lib/auth";
import { GET, PATCH } from "@/app/api/admin/notifications/route";

const authMock = auth as jest.Mock;

function req(url: string, init?: RequestInit): any {
  return new Request(url, init);
}

describe("GET /api/admin/notifications validation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockResolvedValue({ user: { role: "admin", id: "1", email: "admin@x" } });
    sqliteMock.getOutboundNotifications.mockReturnValue([
      { id: "n1", status: "sent", channel: "telegram" },
    ]);
    sqliteMock.countOutboundNotifications.mockReturnValue(1);
  });

  it("rejects an invalid from date with 400", async () => {
    const res = await GET(req("http://localhost/api/admin/notifications?from=not-a-date"));
    expect(res.status).toBe(400);
    expect(sqliteMock.getOutboundNotifications).not.toHaveBeenCalled();
  });

  it("rejects an invalid to date with 400", async () => {
    const res = await GET(req("http://localhost/api/admin/notifications?to=nope"));
    expect(res.status).toBe(400);
  });

  it("rejects a non-numeric limit with 400", async () => {
    const res = await GET(req("http://localhost/api/admin/notifications?limit=abc"));
    expect(res.status).toBe(400);
  });

  it("returns items for valid from/to/limit filters", async () => {
    const res = await GET(
      req(
        "http://localhost/api/admin/notifications?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z&limit=25",
      ),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.items).toHaveLength(1);
    expect(json.limit).toBe(25);
    const filters = sqliteMock.getOutboundNotifications.mock.calls[0][0];
    expect(filters.from).toBe("2026-01-01T00:00:00Z");
    expect(filters.to).toBe("2026-02-01T00:00:00Z");
  });
});

describe("PATCH /api/admin/notifications validation", () => {
  const patchReq = (body: unknown) =>
    req("http://localhost/api/admin/notifications", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockResolvedValue({ user: { role: "admin", id: "1", email: "admin@x" } });
  });

  it("rejects a non-array ids value with 400", async () => {
    const res = await PATCH(patchReq({ action: "cancel", ids: "n1" }));
    expect(res.status).toBe(400);
  });

  it("rejects non-string ids entries with 400", async () => {
    const res = await PATCH(patchReq({ action: "cancel", ids: [123, null] }));
    expect(res.status).toBe(400);
  });

  it("rejects a non-string action with 400", async () => {
    const res = await PATCH(patchReq({ action: 5, ids: ["n1"] }));
    expect(res.status).toBe(400);
  });
});
