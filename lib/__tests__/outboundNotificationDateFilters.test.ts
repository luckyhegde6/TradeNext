/* @jest-environment node */

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  db8: { orm: { public: { OutboundNotification: {} } } },
}));

jest.mock("@prisma/orm-postgres/orm-client", () => ({ __esModule: true, or: jest.fn() }));

jest.mock("@/lib/db-utils", () => ({
  __esModule: true,
  isDbUnavailableError: jest.fn(() => false),
}));

const sqliteMock = { getOutboundNotifications: jest.fn() };

jest.mock("@/lib/sqlite", () => ({
  __esModule: true,
  getSqliteFallback: jest.fn(() => sqliteMock),
}));

import { getOutboundNotifications } from "@/lib/services/outboundNotificationService";

describe("getOutboundNotifications SQLite date filters", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sqliteMock.getOutboundNotifications.mockReturnValue([]);
  });

  it("passes from/to through to the SQLite mirror", async () => {
    await getOutboundNotifications({
      channel: "telegram",
      from: "2026-01-01T00:00:00Z",
      to: "2026-02-01T00:00:00Z",
      q: "hello",
      limit: 25,
      offset: 5,
    });
    expect(sqliteMock.getOutboundNotifications).toHaveBeenCalledTimes(1);
    const opts = sqliteMock.getOutboundNotifications.mock.calls[0][0];
    expect(opts).toMatchObject({
      channel: "telegram",
      from: "2026-01-01T00:00:00Z",
      to: "2026-02-01T00:00:00Z",
      q: "hello",
      limit: 25,
      offset: 5,
    });
  });

  it("defensively ignores invalid date strings", async () => {
    await getOutboundNotifications({ from: "not-a-date", to: "also-bad" });
    const opts = sqliteMock.getOutboundNotifications.mock.calls[0][0];
    expect(opts.from).toBeUndefined();
    expect(opts.to).toBeUndefined();
  });
});
