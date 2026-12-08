/**
 * Tests for sessionService (v3.5.4).
 *
 * Covers:
 *   - createUserSession(): creates a row with a 64-hex session token + expiry
 *   - invalidateSession(): matches by record id (admin UI) OR session token (signOut)
 *   - updateSessionActivity(): touches lastActiveAt only for valid sessions
 *   - getSessionStats(): aggregates total/active/expired/usersWithSessions
 *   - invalidateUserTokens(): bumps tokenVersion + sessionId, invalidates DB sessions
 *
 * IMPORTANT: Do NOT use `import { jest } from "@jest/globals"`.
 * SWC (used by next/jest) requires `jest` to be the global variable
 * for `jest.mock()` hoisting to work correctly.
 */

// ─── Mocks (MUST be before any imports — SWC hoists jest.mock) ─────────

jest.mock("@/lib/logger", () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: mock, info: mock.info, warn: mock.warn, error: mock.error, debug: mock.debug };
});

// The ORM combinators package is ESM-only, which Jest's CJS runtime cannot
// require; the service only needs the combinator to compose predicates.
jest.mock("@prisma/orm-postgres/orm-client", () => ({
  or: jest.fn((...conditions: unknown[]) => conditions),
}));

jest.mock("@/lib/prisma", () => {
  const collection = () => {
    const c: Record<string, jest.Mock> = {};
    for (const m of ["where", "select", "orderBy", "limit", "offset", "include", "groupBy", "having", "distinctOn", "forUpdate"]) {
      c[m] = jest.fn(() => c);
    }
    for (const m of ["first", "all", "create", "update", "updateAll", "updateAndCount", "delete", "deleteAll", "deleteAndCount", "upsert", "aggregate"]) {
      c[m] = jest.fn();
    }
    return c;
  };
  const mock: Record<string, any> = {
    orm: { public: { UserSession: collection(), User: collection() } },
  };
  mock.transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(mock));
  return { __esModule: true, default: mock, db8: mock };
});

// ─── Imports ──────────────────────────────────────────────────────────────

import {
  createUserSession,
  invalidateSession,
  invalidateAllUserSessions,
  updateSessionActivity,
  getUserSessions,
  getAllActiveSessions,
  cleanupExpiredSessions,
  getSessionStats,
  invalidateUserTokens,
} from "@/lib/services/sessionService";

const prisma = require("@/lib/prisma").db8 as {
  orm: { public: { UserSession: Record<string, jest.Mock>; User: Record<string, jest.Mock> } };
  transaction: jest.Mock;
};
const userSession = prisma.orm.public.UserSession;
const user = prisma.orm.public.User;

describe("sessionService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createUserSession", () => {
    test("creates a session row and returns a hex token", async () => {
      userSession.create.mockResolvedValue({
        id: "uuid-1",
        userId: 7,
        sessionToken: "abc",
        createdAt: new Date(),
      });

      const token = await createUserSession({
        userId: 7,
        ipAddress: "1.2.3.4",
        userAgent: "Mozilla/5.0",
        deviceInfo: "Chrome on Windows",
      });

      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(userSession.create).toHaveBeenCalledTimes(1);
      const arg = userSession.create.mock.calls[0][0];
      expect(arg.userId).toBe(7);
      expect(arg.ipAddress).toBe("1.2.3.4");
      expect(arg.userAgent).toBe("Mozilla/5.0");
      expect(arg.deviceInfo).toBe("Chrome on Windows");
      expect(arg.isActive).toBe(true);
      // 30 days out
      const daysOut = (arg.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
      expect(daysOut).toBeGreaterThan(29.9);
      expect(daysOut).toBeLessThanOrEqual(30);
    });

    test("rethrows when the DB write fails", async () => {
      userSession.create.mockRejectedValue(new Error("DB down"));
      await expect(createUserSession({ userId: 1 })).rejects.toThrow("DB down");
    });
  });

  describe("invalidateSession", () => {
    test("matches by session token (signOut path)", async () => {
      userSession.updateAndCount.mockResolvedValue(1);
      const ok = await invalidateSession("token-abc");
      expect(ok).toBe(true);
      // first where is the OR(id, sessionToken) predicate
      const orPredicate = userSession.where.mock.calls[0][0];
      expect(typeof orPredicate).toBe("function");
      const eq = jest.fn(() => "MATCH");
      orPredicate({ id: { eq }, sessionToken: { eq } });
      expect(eq).toHaveBeenCalledWith("token-abc");
      expect(userSession.where).toHaveBeenCalledWith({ isActive: true });
      expect(userSession.updateAndCount).toHaveBeenCalledWith({ isActive: false });
    });

    test("matches by record id (admin UI path)", async () => {
      userSession.updateAndCount.mockResolvedValue(1);
      const ok = await invalidateSession("uuid-123");
      expect(ok).toBe(true);
      expect(userSession.updateAndCount).toHaveBeenCalledTimes(1);
    });

    test("returns false when no session matched", async () => {
      userSession.updateAndCount.mockResolvedValue(0);
      expect(await invalidateSession("missing")).toBe(false);
    });

    test("returns false on error instead of throwing", async () => {
      userSession.updateAndCount.mockRejectedValue(new Error("boom"));
      expect(await invalidateSession("xyz")).toBe(false);
    });
  });

  describe("invalidateAllUserSessions", () => {
    test("invalidates all active sessions for the user", async () => {
      userSession.updateAndCount.mockResolvedValue(3);
      const count = await invalidateAllUserSessions(7);
      expect(count).toBe(3);
      expect(userSession.where).toHaveBeenNthCalledWith(1, { userId: 7, isActive: true });
      expect(userSession.updateAndCount).toHaveBeenCalledWith({ isActive: false });
    });

    test("excludes the current session when a token is passed", async () => {
      userSession.updateAndCount.mockResolvedValue(2);
      await invalidateAllUserSessions(7, "current-token");
      const excludePredicate = userSession.where.mock.calls[1][0];
      const neq = jest.fn(() => "NOT-CURRENT");
      expect(excludePredicate({ sessionToken: { neq } })).toBe("NOT-CURRENT");
      expect(neq).toHaveBeenCalledWith("current-token");
    });
  });

  describe("updateSessionActivity", () => {
    test("touches lastActiveAt for a valid session", async () => {
      userSession.updateAndCount.mockResolvedValue(1);
      const ok = await updateSessionActivity("token");
      expect(ok).toBe(true);
      expect(userSession.where).toHaveBeenNthCalledWith(1, { sessionToken: "token", isActive: true });
      const expiryPredicate = userSession.where.mock.calls[1][0];
      const gt = jest.fn(() => "FUTURE");
      expect(expiryPredicate({ expiresAt: { gt } })).toBe("FUTURE");
      expect(gt.mock.calls[0][0]).toBeInstanceOf(Date);
      expect(userSession.updateAndCount).toHaveBeenCalledWith({ lastActiveAt: expect.any(Date) });
    });

    test("returns false if no valid session", async () => {
      userSession.updateAndCount.mockResolvedValue(0);
      expect(await updateSessionActivity("stale")).toBe(false);
    });
  });

  describe("getUserSessions / getAllActiveSessions", () => {
    test("returns active sessions for a user", async () => {
      const rows = [{ id: "a", userId: 7, isActive: true }];
      userSession.all.mockResolvedValue(rows);
      const sessions = await getUserSessions(7);
      expect(sessions).toEqual(rows);
      expect(userSession.where).toHaveBeenNthCalledWith(1, { userId: 7, isActive: true });
      const orderBy = userSession.orderBy.mock.calls[0][0];
      const desc = jest.fn(() => "DESC");
      expect(orderBy({ lastActiveAt: { desc } })).toBe("DESC");
    });

    test("returns empty array on error", async () => {
      userSession.all.mockRejectedValue(new Error("x"));
      expect(await getAllActiveSessions()).toEqual([]);
    });
  });

  describe("cleanupExpiredSessions", () => {
    test("deletes expired/inactive sessions", async () => {
      userSession.deleteAndCount.mockResolvedValue(5);
      const count = await cleanupExpiredSessions();
      expect(count).toBe(5);
      expect(userSession.where).toHaveBeenCalledWith(expect.any(Function));
    });
  });

  describe("getSessionStats", () => {
    test("aggregates counts and unique users", async () => {
      userSession.aggregate
        .mockResolvedValueOnce({ n: 10 }) // total
        .mockResolvedValueOnce({ n: 4 })  // active
        .mockResolvedValueOnce({ n: 6 })  // expired
        .mockResolvedValueOnce([{ userId: 1 }, { userId: 2 }]); // grouped users

      const stats = await getSessionStats();
      expect(stats).toEqual({ total: 10, active: 4, expired: 6, usersWithSessions: 2 });
    });

    test("returns all-zero fallback on error", async () => {
      userSession.aggregate.mockRejectedValue(new Error("x"));
      expect(await getSessionStats()).toEqual({ total: 0, active: 0, expired: 0, usersWithSessions: 0 });
    });
  });

  describe("invalidateUserTokens", () => {
    test("bumps tokenVersion and invalidates DB sessions", async () => {
      user.first.mockResolvedValue({ tokenVersion: 2 });
      user.update.mockResolvedValue({});
      userSession.updateAndCount.mockResolvedValue(2);

      const version = await invalidateUserTokens(7);

      expect(version).toBe(3);
      expect(user.where).toHaveBeenNthCalledWith(1, { id: 7 });
      expect(user.update).toHaveBeenCalledWith(
        expect.objectContaining({ tokenVersion: 3, currentSessionId: expect.any(String) })
      );
      expect(userSession.updateAndCount).toHaveBeenCalledWith({ isActive: false });
    });

    test("returns -1 when user is not found", async () => {
      user.first.mockResolvedValue(null);
      expect(await invalidateUserTokens(999)).toBe(-1);
    });

    test("returns -1 on error", async () => {
      user.first.mockRejectedValue(new Error("x"));
      expect(await invalidateUserTokens(7)).toBe(-1);
    });
  });
});
