import { db8 } from "@/lib/prisma";
import { or } from "@prisma/orm-postgres/orm-client";
import logger from "@/lib/logger";

// Session configuration
const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // 30 days in seconds

/**
 * Generate a secure random token using Web Crypto API
 */
function generateSecureToken(): string {
  const array = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(array);
  } else {
    // Fallback for edge cases
    for (let i = 0; i < 32; i++) {
      array[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(array, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Session Service - Handles user session management in the database
 */

export interface CreateSessionParams {
  userId: number;
  ipAddress?: string;
  userAgent?: string;
  deviceInfo?: string;
  location?: string;
}

export interface SessionInfo {
  id: string;
  userId: number;
  ipAddress: string | null;
  userAgent: string | null;
  deviceInfo: string | null;
  location: string | null;
  isActive: boolean;
  expiresAt: Date;
  lastActiveAt: Date;
  createdAt: Date;
}

/**
 * Create a new user session in the database
 */
export async function createUserSession(params: CreateSessionParams): Promise<string> {
  const { userId, ipAddress, userAgent, deviceInfo, location } = params;
  
  // Generate a secure session token
  const sessionToken = generateSecureToken();
  
  // Calculate expiry (30 days from now)
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE * 1000);

  try {
    const session = await db8.orm.public.UserSession.create({
      userId,
      sessionToken,
      ipAddress,
      userAgent,
      deviceInfo,
      location,
      expiresAt,
      isActive: true,
    });

    logger.info({ 
      msg: "Session: Created new session", 
      userId, 
      sessionId: session.id,
      ipAddress 
    });

    return sessionToken;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to create session", 
      userId, 
      error: error instanceof Error ? error.message : String(error) 
    });
    throw error;
  }
}

/**
 * Invalidate a session by its record id (UUID) or session token.
 * The admin UI passes the record id; the auth signOut flow passes the session token.
 */
export async function invalidateSession(sessionIdOrToken: string): Promise<boolean> {
  try {
    const count = await db8.orm.public.UserSession
      .where((s) => or(s.id.eq(sessionIdOrToken), s.sessionToken.eq(sessionIdOrToken)))
      .where({ isActive: true })
      .updateAndCount({
        isActive: false,
      });

    logger.info({ 
      msg: "Session: Invalidated session", 
      sessionToken: sessionIdOrToken.substring(0, 8) + "...",
      count
    });

    return count > 0;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to invalidate session", 
      error: error instanceof Error ? error.message : String(error) 
    });
    return false;
  }
}

/**
 * Invalidate all sessions for a user (except the current one)
 */
export async function invalidateAllUserSessions(userId: number, currentSessionToken?: string): Promise<number> {
  try {
    let query = db8.orm.public.UserSession.where({
      userId,
      isActive: true,
    });

    // Exclude current session if provided
    if (currentSessionToken) {
      query = query.where((s) => s.sessionToken.neq(currentSessionToken));
    }

    const count = await query.updateAndCount({
      isActive: false,
    });

    logger.info({ 
      msg: "Session: Invalidated all user sessions", 
      userId, 
      count 
    });

    return count;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to invalidate all sessions", 
      userId,
      error: error instanceof Error ? error.message : String(error) 
    });
    return 0;
  }
}

/**
 * Update session last active timestamp
 */
export async function updateSessionActivity(sessionToken: string): Promise<boolean> {
  try {
    // Only update if the session is still valid (not expired)
    const count = await db8.orm.public.UserSession
      .where({ sessionToken, isActive: true })
      .where((s) => s.expiresAt.gt(new Date()))
      .updateAndCount({
        lastActiveAt: new Date(),
      });

    return count > 0;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to update session activity", 
      error: error instanceof Error ? error.message : String(error) 
    });
    return false;
  }
}

/**
 * Get all active sessions for a user
 */
export async function getUserSessions(userId: number): Promise<SessionInfo[]> {
  try {
    const sessions = await db8.orm.public.UserSession
      .where({ userId, isActive: true })
      .where((s) => s.expiresAt.gt(new Date()))
      .select(
        "id",
        "userId",
        "ipAddress",
        "userAgent",
        "deviceInfo",
        "location",
        "isActive",
        "expiresAt",
        "lastActiveAt",
        "createdAt",
      )
      .orderBy((s) => s.lastActiveAt.desc())
      .all();

    return sessions;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to get user sessions", 
      userId,
      error: error instanceof Error ? error.message : String(error) 
    });
    return [];
  }
}

/**
 * Get all active sessions (admin view - all users)
 */
export async function getAllActiveSessions(): Promise<SessionInfo[]> {
  try {
    const sessions = await db8.orm.public.UserSession
      .where({ isActive: true })
      .where((s) => s.expiresAt.gt(new Date()))
      .select(
        "id",
        "userId",
        "ipAddress",
        "userAgent",
        "deviceInfo",
        "location",
        "isActive",
        "expiresAt",
        "lastActiveAt",
        "createdAt",
      )
      .orderBy((s) => s.lastActiveAt.desc())
      .all();

    return sessions;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to get all sessions", 
      error: error instanceof Error ? error.message : String(error) 
    });
    return [];
  }
}

/**
 * Clean up expired sessions (can be run as a cron job)
 */
export async function cleanupExpiredSessions(): Promise<number> {
  try {
    const count = await db8.orm.public.UserSession
      .where((s) => or(s.expiresAt.lt(new Date()), s.isActive.eq(false)))
      .deleteAndCount();

    logger.info({ 
      msg: "Session: Cleaned up expired sessions", 
      count 
    });

    return count;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to cleanup sessions", 
      error: error instanceof Error ? error.message : String(error) 
    });
    return 0;
  }
}

/**
 * Get session statistics
 */
export async function getSessionStats(): Promise<{
  total: number;
  active: number;
  expired: number;
  usersWithSessions: number;
}> {
  try {
    const now = new Date();
    
    const [total, active, expired, usersWithSessions] = await Promise.all([
      db8.orm.public.UserSession.aggregate((a) => ({ n: a.count() })),
      db8.orm.public.UserSession
        .where({ isActive: true })
        .where((s) => s.expiresAt.gt(now))
        .aggregate((a) => ({ n: a.count() })),
      db8.orm.public.UserSession
        .where((s) => or(s.isActive.eq(false), s.expiresAt.lte(now)))
        .aggregate((a) => ({ n: a.count() })),
      db8.orm.public.UserSession
        .where({ isActive: true })
        .where((s) => s.expiresAt.gt(now))
        .groupBy("userId")
        .aggregate((a) => ({ n: a.count() })),
    ]);

    return {
      total: total.n,
      active: active.n,
      expired: expired.n,
      usersWithSessions: usersWithSessions.length,
    };
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to get session stats", 
      error: error instanceof Error ? error.message : String(error) 
    });
    return { total: 0, active: 0, expired: 0, usersWithSessions: 0 };
  }
}

/**
 * Increment user token version and clear session ID to invalidate all their JWT tokens
 * This forces all sessions to re-authenticate
 */
export async function invalidateUserTokens(userId: number): Promise<number> {
  try {
    const user = await db8.orm.public.User
      .select("tokenVersion")
      .first({ id: userId });
    
    if (!user) {
      logger.warn({ msg: "Session: User not found for token invalidation", userId });
      return -1;
    }
    
    const newVersion = user.tokenVersion + 1;
    
    // Generate new sessionId to invalidate all existing JWT tokens
    const newSessionId = crypto.randomUUID();
    
    await db8.orm.public.User.where({ id: userId }).update({
      tokenVersion: newVersion,
      currentSessionId: newSessionId  // Clear current sessionId to invalidate all JWT tokens
    });

    // Also invalidate all sessions in the database
    await db8.orm.public.UserSession
      .where({ userId, isActive: true })
      .updateAndCount({ isActive: false });
    
    logger.info({ 
      msg: "Session: Invalidated all tokens for user", 
      userId, 
      newVersion,
      newSessionId: newSessionId.substring(0, 8) + "..."
    });
    
    return newVersion;
  } catch (error) {
    logger.error({ 
      msg: "Session: Failed to invalidate user tokens", 
      userId,
      error: error instanceof Error ? error.message : String(error) 
    });
    return -1;
  }
}
