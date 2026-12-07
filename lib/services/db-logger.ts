// lib/services/db-logger.ts - Database-backed logger (durable, queryable)
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { randomUUID } from "crypto";

export type LogLevel = "info" | "warn" | "error" | "debug";

export interface LogEntry {
  level: LogLevel;
  message: string;
  source?: string;
  taskId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

// Default retention period in days
const DEFAULT_RETENTION_DAYS = 7;

/**
 * Log an entry to the database.
 *
 * WRITE-BEHIND QUEUE (v3.22.0): the durable row lands in local SQLite
 * (`wb_server_log`) with a client-side uuid id so a later bulk-flush to Prisma
 * is idempotent (`INSERT OR REPLACE` by id), at zero Prisma ops per call. The
 * enqueue itself is sub-ms and fire-and-forget, so this never blocks or
 * stalls the request/worker path (the pre-v3.22 path awaited a Prisma create).
 */
export async function logToDb(entry: LogEntry): Promise<void> {
  try {
    void import("@/lib/sqlite").then(({ enqueueWriteBehind }) => {
      enqueueWriteBehind("server_log", {
        id: randomUUID(),
        level: entry.level,
        message: entry.message,
        source: entry.source || "system",
        task_id: entry.taskId || null,
        metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
        ip_address: entry.ipAddress || null,
        user_agent: entry.userAgent || null,
        request_id: entry.requestId || null,
      });
    });
  } catch (error) {
    // If queueing fails, at least log to console
    console.error("[DB-Logger] Failed to enqueue database log:", error);
    console.log(`[${entry.level.toUpperCase()}] ${entry.message}`, entry.metadata);
  }
}

/**
 * Quick log helpers
 */
export async function dbInfo(message: string, metadata?: Record<string, unknown>, source = "system"): Promise<void> {
  return logToDb({ level: "info", message, source, metadata });
}

export async function dbWarn(message: string, metadata?: Record<string, unknown>, source = "system"): Promise<void> {
  return logToDb({ level: "warn", message, source, metadata });
}

export async function dbError(message: string, metadata?: Record<string, unknown>, source = "system"): Promise<void> {
  return logToDb({ level: "error", message, source, metadata });
}

export async function dbDebug(message: string, metadata?: Record<string, unknown>, source = "system"): Promise<void> {
  return logToDb({ level: "debug", message, source, metadata });
}

/**
 * Get logs from database
 */
export async function getDbLogs(options: {
  level?: LogLevel;
  source?: string;
  taskId?: string;
  fromDate?: Date;
  toDate?: Date;
  limit?: number;
  offset?: number;
} = {}): Promise<{ logs: Array<{
  id: string;
  level: string;
  message: string;
  source: string | null;
  taskId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}>; total: number }> {
  const { level, source, taskId, fromDate, toDate, limit = 100, offset = 0 } = options;

  let query = db8.orm.public.ServerLog;

  if (level) query = query.where({ level });
  if (source) query = query.where({ source });
  if (taskId) query = query.where({ taskId });
  if (fromDate) query = query.where((r) => r.createdAt.gte(fromDate));
  if (toDate) query = query.where((r) => r.createdAt.lte(toDate));

  const [rawLogs, total] = await Promise.all([
    query.orderBy((r) => r.createdAt.desc()).limit(limit).offset(offset).all(),
    query.aggregate((a) => ({ n: a.count() })),
  ]);

  // Transform logs to ensure metadata is properly typed
  const logs = rawLogs.map((log: typeof rawLogs[number]) => ({
    ...log,
    metadata: log.metadata as Record<string, unknown> | null,
  }));

  return { logs, total: total.n };
}

/**
 * Clean up old logs - keeps logs for specified days
 */
export async function cleanupOldLogs(retentionDays = DEFAULT_RETENTION_DAYS): Promise<number> {
  try {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

    const deleted = await db8.orm.public.ServerLog
      .where((r) => r.createdAt.lt(cutoffDate))
      .deleteAndCount();

    logger.info({ msg: "Cleaned up old server logs", deleted, retentionDays });
    return deleted;
  } catch (error) {
    logger.error({ msg: "Failed to cleanup old logs", error });
    return 0;
  }
}

/**
 * Get log statistics
 */
export async function getLogStats(): Promise<{
  total: number;
  byLevel: Record<string, number>;
  bySource: Record<string, number>;
  oldest: Date | null;
  newest: Date | null;
}> {
  const [total, byLevelRaw, bySourceRaw, oldest, newest] = await Promise.all([
    db8.orm.public.ServerLog.aggregate((a) => ({ n: a.count() })),
    db8.orm.public.ServerLog.groupBy("level").aggregate((a) => ({ n: a.count() })),
    db8.orm.public.ServerLog.groupBy("source").aggregate((a) => ({ n: a.count() })),
    db8.orm.public.ServerLog.select("createdAt").orderBy((r) => r.createdAt.asc()).first(),
    db8.orm.public.ServerLog.select("createdAt").orderBy((r) => r.createdAt.desc()).first(),
  ]);

  const byLevel: Record<string, number> = {};
  for (const item of byLevelRaw) {
    byLevel[item.level] = item.n;
  }

  const bySource: Record<string, number> = {};
  for (const item of bySourceRaw) {
    bySource[item.source || "null"] = item.n;
  }

  return {
    total: total.n,
    byLevel,
    bySource,
    oldest: oldest?.createdAt || null,
    newest: newest?.createdAt || null,
  };
}
