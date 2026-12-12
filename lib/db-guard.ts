// lib/db-guard.ts
//
// Shared DB guard core for the Prisma 7 → 8 migration (Plan 44, Phase 2).
// The same counters / breaker / error recording serve BOTH the transitional
// Prisma 7 client (`$allOperations` in lib/prisma.ts) and the Prisma 8 runtime
// middleware, so the two paths cannot drift while call sites migrate.
//
// Deliberately Prisma-free: unit-testable without instantiating a client.

import logger from "./logger";
import {
  classifyDbError,
  closePlanLimitBreaker,
  isBenignUniqueConflict,
  isPlanLimitBreakerOpen,
  isPlanLimitHoldError,
  openPlanLimitBreaker,
  PlanLimitOpenError,
  type DbErrorType,
} from "./db-utils";

const g = globalThis as any;

// ─── IST day key + operations counter (v3.19.0) ──────────────────────────
// Tracks reads/writes per calendar day (IST). The counter lives on globalThis
// so it survives hot-reloads in dev and is shared across module graphs.
export function getIstDayKey(): string {
  const now = new Date();
  // IST date key (YYYY-MM-DD)
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().split("T")[0];
}

if (!g.__dbOpsCounter || g.__dbOpsCounter._day !== getIstDayKey()) {
  g.__dbOpsCounter = { reads: 0, writes: 0, _day: getIstDayKey() };
}
export const dbOpsCounter: { reads: number; writes: number; _day: string } = g.__dbOpsCounter;

function refreshOpsDay(): void {
  const today = getIstDayKey();
  if (dbOpsCounter._day !== today) {
    dbOpsCounter.reads = 0;
    dbOpsCounter.writes = 0;
    dbOpsCounter._day = today;
  }
}

export type DbOperationKind = "read" | "write";

/** Count one database operation (one ORM call or one standalone statement). */
export function tallyDbOperation(kind: DbOperationKind): void {
  refreshOpsDay();
  if (kind === "write") dbOpsCounter.writes++;
  else dbOpsCounter.reads++;
}

export const WRITE_BUDGET = Number(process.env.DB_WRITE_BUDGET) || 8_000;
export const WRITE_BUDGET_CONFIG = WRITE_BUDGET;

/** Public API (v3.19.0): true once the write count reaches the budget. */
export function isDbWriteBudgetExceeded(): boolean {
  refreshOpsDay();
  return dbOpsCounter.writes >= WRITE_BUDGET;
}

/**
 * Guard semantics preserved from the v3.19.0 `$allOperations` wrapper: the
 * counter is incremented first and the operation is rejected only when the
 * count is strictly ABOVE the budget, so exactly `WRITE_BUDGET` writes pass.
 */
export function shouldRejectWriteOperation(): boolean {
  refreshOpsDay();
  return dbOpsCounter.writes > WRITE_BUDGET;
}

// ─── DB error counts by type (v3.21.1) ────────────────────────────────────
const DB_ERROR_TYPES: DbErrorType[] = [
  "plan_limit",
  "timeout",
  "accelerate_proxy",
  "connection",
  "write_budget",
  "other",
];

function seedErrorCounts(): Record<DbErrorType, number> {
  const seed: any = {};
  for (const t of DB_ERROR_TYPES) seed[t] = 0;
  return seed as Record<DbErrorType, number>;
}

if (!g.__dbErrorCounts || (g.__dbErrorCounts as { _day: string })._day !== getIstDayKey()) {
  g.__dbErrorCounts = { _day: getIstDayKey(), counts: seedErrorCounts() };
}
export const dbErrorCounts: { _day: string; counts: Record<DbErrorType, number> } =
  g.__dbErrorCounts;

export function getDbErrorCounts(): { day: string; counts: Record<DbErrorType, number> } {
  const today = getIstDayKey();
  if (dbErrorCounts._day !== today) {
    dbErrorCounts._day = today;
    dbErrorCounts.counts = seedErrorCounts();
  }
  return { day: dbErrorCounts._day, counts: { ...dbErrorCounts.counts } };
}

// ─── DB failure ring buffer (v3.20.1) ─────────────────────────────────────
export interface DbErrorEntry {
  at: string;
  model: string;
  operation: string;
  message: string;
}

const DB_ERROR_BUFFER_SIZE = 50;
if (!g.__dbErrorLog) g.__dbErrorLog = [] as DbErrorEntry[];
const dbErrorLog: DbErrorEntry[] = g.__dbErrorLog;

export function recordDbError(model: string, operation: string, error: unknown): void {
  dbErrorLog.push({
    at: new Date().toISOString(),
    model,
    operation,
    message: error instanceof Error ? error.message : String(error),
  });
  if (dbErrorLog.length > DB_ERROR_BUFFER_SIZE) dbErrorLog.shift();

  const today = getIstDayKey();
  if (dbErrorCounts._day !== today) {
    dbErrorCounts._day = today;
    dbErrorCounts.counts = seedErrorCounts();
  }
  const type = classifyDbError(error);
  dbErrorCounts.counts[type] = (dbErrorCounts.counts[type] || 0) + 1;
}

export function getDbErrorLog(): DbErrorEntry[] {
  return [...dbErrorLog];
}

// ─── Plan-limit breaker wiring (v3.20.3 / v3.26.0) ────────────────────────
const BREAKER_TRIP_LOG_THROTTLE_MS = 60_000;

/** A successful probe while the breaker was open means the hold lifted. */
export function observeDbSuccess(): void {
  if (typeof g.__planLimitOpenAt === "number") closePlanLimitBreaker();
}

/**
 * Record a failed DB operation and trip the plan-limit breaker only on a
 * genuine hold (never on a bare timeout / transient connection error).
 * Benign application-level unique conflicts (P2002 / SQLSTATE 23505) are not
 * DB health faults and are skipped entirely.
 */
export function observeDbError(error: unknown, model = "?", operation = "raw"): void {
  if (isBenignUniqueConflict(error)) return;
  recordDbError(model, operation, error);
  if (isPlanLimitHoldError(error)) {
    openPlanLimitBreaker();
    if (Date.now() - (g.__lastBreakerTripLog ?? 0) >= BREAKER_TRIP_LOG_THROTTLE_MS) {
      g.__lastBreakerTripLog = Date.now();
      logger.warn({
        msg: "Plan-limit breaker OPEN — tripping error",
        model,
        operation,
        error: error instanceof Error ? error.message : String(error),
        type: classifyDbError(error),
      });
    }
  }
}

// ─── Database URL selection (preserved from lib/prisma.ts) ────────────────
export interface DatabaseEnv {
  [key: string]: string | undefined;
  ENVIRONMENT?: string;
  USE_REMOTE_DB?: string;
  DATABASE_URL?: string;
  DATABASE_REMOTE?: string;
}

/**
 * - ENVIRONMENT=local + USE_REMOTE_DB=true → DATABASE_REMOTE
 * - ENVIRONMENT=local otherwise           → DATABASE_URL
 * - anything else (production/development) → DATABASE_URL, DATABASE_REMOTE only as fallback
 */
export function resolveDatabaseUrl(env: DatabaseEnv = process.env): string {
  const environment = env.ENVIRONMENT || "development";
  if (environment === "local") {
    if (env.USE_REMOTE_DB === "true" && env.DATABASE_REMOTE) return env.DATABASE_REMOTE;
    return env.DATABASE_URL || "";
  }
  return env.DATABASE_URL || env.DATABASE_REMOTE || "";
}

export function isAccelerateUrl(url: string): boolean {
  return url.startsWith("prisma+postgres://") || url.startsWith("prisma://");
}

/**
 * The Prisma 8 runtime speaks `postgres://` / `postgresql://` only. Accelerate
 * URLs are rejected with an explicit reason instead of being silently misused.
 */
export function prisma8UrlRejection(url: string): string | null {
  if (!url || !isAccelerateUrl(url)) return null;
  return (
    "Prisma 8 runtime does not support Accelerate/prisma:// URLs. " +
    "Use a direct postgresql:// connection string (DATABASE_URL or DATABASE_REMOTE)."
  );
}

// ─── Per-query timeout ────────────────────────────────────────────────────
// Middleware observes activities and cannot abort an in-flight statement, so
// the Prisma 8 path enforces the same deadline at the pg driver (statement /
// query timeout). The Prisma 7 path keeps its Promise.race wrapper.
export function resolveQueryTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  return Number(env.PRISMA_QUERY_TIMEOUT_MS) || 120_000;
}

// ─── pg pool size cap (serverless connection-limit guard) ─────────────────
// Each Netlify lambda instance creates its own pg pool; with max: 5 the fleet
// exhausts the role's connection limit (53300). Cap per-instance size on
// Netlify; PRISMA_DB_POOL_MAX overrides the computed max when it is a positive
// integer so operators can tune without a code change.
export interface DbPoolLimits {
  readonly max: number;
  readonly min: number;
}

export function resolveDbPoolLimits(
  env: Record<string, string | undefined> = process.env,
  isServerless = false,
): DbPoolLimits {
  const override = Number(env.PRISMA_DB_POOL_MAX);
  const max = Number.isInteger(override) && override > 0 ? override : isServerless ? 2 : 5;
  return { max, min: isServerless ? 0 : 1 };
}

// ─── SQL statement classification ─────────────────────────────────────────
const WRITE_KEYWORDS = new Set([
  "insert",
  "update",
  "delete",
  "merge",
  "truncate",
  "create",
  "alter",
  "drop",
  "copy",
  "grant",
  "revoke",
  "comment",
  "vacuum",
  "analyze",
  "reindex",
  "cluster",
  "refresh",
]);

/** Classify a statement by its leading SQL keyword (CTEs count as reads). */
export function classifySqlStatement(sql: string | undefined): DbOperationKind {
  if (!sql) return "read";
  const normalized = sql
    .replace(/^\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)+/g, "")
    .trimStart()
    .toLowerCase();
  const first = normalized.split(/[\s(]+/, 1)[0];
  return WRITE_KEYWORDS.has(first) ? "write" : "read";
}

// ─── Prisma 8 middleware (structural types keep this module Prisma-free) ──
export interface DbGuardPlan {
  readonly sql?: string;
  readonly meta?: { readonly lane?: string };
}
export interface DbGuardActivity {
  readonly kind: string;
  readonly id?: string;
}
export interface DbGuardEndedResult {
  readonly kind: string;
  readonly outcome: string;
  readonly latencyMs?: number;
  readonly source?: string;
}
export interface DbGuardLog {
  info(event: unknown): void;
  warn(event: unknown): void;
  error(event: unknown): void;
}
export interface DbGuardContext {
  readonly parent?: DbGuardContext;
  readonly log?: DbGuardLog;
  state(key: string | symbol): Record<string | symbol, unknown>;
}
export interface DbGuardMiddleware {
  readonly name: string;
  readonly familyId: "sql";
  activityStarted?(activity: DbGuardActivity, ctx: DbGuardContext): Promise<void>;
  beforeEncode?(plan: DbGuardPlan, ctx: DbGuardContext): Promise<void>;
  activityEnded?(
    activity: DbGuardActivity,
    result: DbGuardEndedResult,
    ctx: DbGuardContext,
  ): Promise<void>;
}

const GUARD_STATE = Symbol("tradenext.dbGuard.state");
const GUARD_CLIENT = Symbol("tradenext.dbGuard.client");

function findOwningClientState(
  ctx: DbGuardContext,
): Record<string | symbol, unknown> | undefined {
  let current: DbGuardContext | undefined = ctx;
  while (current) {
    if (current.state(GUARD_CLIENT)["isClient"]) return current.state(GUARD_CLIENT);
    current = current.parent;
  }
  return undefined;
}

/**
 * Prisma 8 middleware replacing the Prisma 7 `$allOperations` wrapper:
 * breaker fast-fail, IST ops counting (once per ORM call), write-budget
 * guard (raw lane exempt), and opt-in query timing logs.
 */
export function createDbGuardMiddleware(options: { queryLog?: boolean } = {}): DbGuardMiddleware {
  return {
    name: "tradenext-db-guard",
    familyId: "sql",

    async activityStarted(activity, ctx) {
      // Client activities (e.g. `orm-call`) contain a hyphen. Mark them so the
      // statements beneath them are counted as ONE operation, matching the
      // per-operation Prisma 7 counter instead of per-statement.
      if (activity.kind.includes("-")) ctx.state(GUARD_CLIENT)["isClient"] = true;
    },

    async beforeEncode(plan, ctx) {
      // Fail fast without touching the database while a plan-limit hold is suspected.
      if (isPlanLimitBreakerOpen()) throw new PlanLimitOpenError();

      const kind = classifySqlStatement(plan.sql);

      const owner = findOwningClientState(ctx) ?? ctx.state(GUARD_STATE);
      if (!owner["counted"]) {
        owner["counted"] = true;
        tallyDbOperation(kind);
      }

      // Raw-lane statements (lane !== 'orm-client') stand in for Prisma 7's
      // executeRaw exemption: critical infrastructure writes are never blocked.
      const isRawLane = plan.meta?.lane !== "orm-client";
      if (kind === "write" && !isRawLane && shouldRejectWriteOperation()) {
        const error = new Error(
          `DB write budget exceeded (${dbOpsCounter.writes}/${WRITE_BUDGET} writes today). Try again tomorrow or set DB_WRITE_BUDGET env.`,
        );
        logger.warn({
          msg: "DB write budget exceeded",
          writes: dbOpsCounter.writes,
          budget: WRITE_BUDGET,
        });
        observeDbError(error, "?", "write");
        throw error;
      }

      if (options.queryLog) ctx.state(GUARD_STATE)["sql"] = plan.sql;
    },

    async activityEnded(activity, result, ctx) {
      if (result.kind !== "statement") return;
      if (result.outcome === "succeeded") observeDbSuccess();
      if (options.queryLog) {
        (ctx.log ?? logger).info({
          msg: "prisma8:query",
          sql: ctx.state(GUARD_STATE)["sql"],
          latencyMs: result.latencyMs,
          outcome: result.outcome,
          source: result.source,
        });
      }
    },
  };
}

// ─── pg driver observation ────────────────────────────────────────────────
// Prisma 8 lifecycle hooks expose only an outcome, not the thrown error, so
// error recording / breaker tripping happens where the pg client sees it.
export interface QueryableLike {
  query: (...args: any[]) => any;
}
export interface PoolLike {
  connect: (...args: any[]) => any;
}

const GUARDED_QUERY = Symbol.for("tradenext.pg.guardedQuery");
const GUARDED_POOL = Symbol.for("tradenext.pg.guardedPool");

export function guardQueryable<T extends QueryableLike>(client: T): T {
  if ((client as any)[GUARDED_QUERY]) return client;
  const original = client.query.bind(client);
  (client as any).query = function (...args: any[]) {
    const last = args[args.length - 1];
    if (typeof last === "function") return original(...args);
    const result = original(...args);
    if (!result || typeof result.then !== "function") return result;
    return result.then(
      (value: unknown) => {
        observeDbSuccess();
        return value;
      },
      (error: unknown) => {
        observeDbError(
          error,
          "?",
          classifySqlStatement(typeof args[0] === "string" ? args[0] : undefined),
        );
        throw error;
      },
    );
  };
  (client as any)[GUARDED_QUERY] = true;
  return client;
}

export function guardPool<P extends PoolLike>(pool: P): P {
  if ((pool as any)[GUARDED_POOL]) return pool;
  const originalConnect = pool.connect.bind(pool);
  (pool as any).connect = function (...args: any[]) {
    const last = args[args.length - 1];
    if (typeof last === "function") return originalConnect(...args);
    const pending = originalConnect();
    return pending && typeof pending.then === "function" ? pending.then(guardQueryable) : pending;
  };
  (pool as any)[GUARDED_POOL] = true;
  return pool;
}
