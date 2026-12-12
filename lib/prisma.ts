// Prisma client singleton + DB guard.
//
// Prisma 8 only (Plan 44): the runtime core is built from the emitted contract
// (`prisma/generated/contract.json`) with the DB guard implemented as Prisma 8
// middleware (beforeEncode / activityEnded). `prisma` / `db` / the default
// export are the same Prisma 8 client, so every call site has one runtime.
import { Pool } from 'pg';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { SqlMiddleware } from '@prisma/orm-postgres/family-runtime';
import type { Contract } from '../prisma/generated/contract';
import contractJson from '../prisma/generated/contract.json';
import logger from './logger';
import { isNetlifyRuntime } from './netlify';
import { otelSetup } from './otel';
import {
  createDbGuardMiddleware,
  guardPool,
  prisma8UrlRejection,
  resolveDatabaseUrl,
  resolveDbPoolLimits,
  resolveQueryTimeoutMs,
} from './db-guard';

// OTel must be initialized BEFORE any Prisma client singleton is constructed
// (opt-in via PRISMA_OTEL_ENABLED=1; no-op otherwise — see lib/otel.ts).
otelSetup();

// Determine environment from ENVIRONMENT env var (defaults to 'development')
// Options: local, development, production
const env = process.env.ENVIRONMENT || 'development';
const isDev = env === 'development' || env === 'local';
const isLocal = env === 'local';
const useRemoteDb = process.env.USE_REMOTE_DB === 'true';

// Database URL selection (preserved semantics):
// - ENVIRONMENT=local + USE_REMOTE_DB=true → DATABASE_REMOTE
// - ENVIRONMENT=local otherwise            → DATABASE_URL (local PostgreSQL)
// - production/development                → DATABASE_URL is authoritative;
//   DATABASE_REMOTE is only a fallback when DATABASE_URL is absent.
const databaseUrl = resolveDatabaseUrl(process.env);

// Opt-in raw SQL query logging (diagnostics/observability).
const enableQueryLog = isDev && process.env.PRISMA_QUERY_LOG === "1";

// Only log in local/development for debugging
if (isDev) {
  logger.info({
    msg: "Prisma: Initializing",
    environment: env,
    isLocal,
    useRemoteDb,
    hasDatabaseUrl: !!databaseUrl,
    dbUrlPrefix: databaseUrl ? databaseUrl.substring(0, 30) + "..." : "none",
  });
}

const QUERY_TIMEOUT_MS = resolveQueryTimeoutMs();

const globalForPrisma = globalThis as unknown as {
  prisma8Client: Prisma8Client | undefined;
  prisma8Pool: Pool | undefined;
};

// ─── Accelerate edge-cache compatibility placeholder ──────────────────────
// Prisma 8 has no Accelerate; the supported cache mechanism is the
// @prisma/orm-extension-middleware-cache middleware. This stays a pass-through
// so existing call sites compile unchanged. No Accelerate cache parity claimed.
export const ACCELERATE_CACHE_TTL =
  Number(process.env.PRISMA_ACCELERATE_CACHE_TTL) || 300; // 5 min default

/**
 * @deprecated No-op placeholder. Previously injected Accelerate
 * `cacheStrategy`; Prisma 8 caching is middleware-based.
 * shortcut: arguments pass through unchanged, upgrade when call sites move to
 * the Prisma 8 cache middleware.
 */
export function withAccelerateCache<T extends (args: any) => any>(
  _strategy: { ttl: number; swr?: number; tags?: string[] },
) {
  return (args: Parameters<T>[0]): ReturnType<T> => args as ReturnType<T>;
}

/**
 * Kept for `lib/db-utils.ts` classification: the Prisma 8 driver reports a
 * per-query deadline as `BUDGET.TIME_EXCEEDED` / `DRIVER.*`; this class is the
 * historical shape still recognized by name.
 */
export class PrismaQueryTimeoutError extends Error {
  constructor(model: string, operation: string) {
    super(`Prisma query ${model}.${operation} timed out after ${QUERY_TIMEOUT_MS}ms`);
    this.name = "PrismaQueryTimeoutError";
  }
}

// ─── Prisma 8 runtime core ────────────────────────────────────────────────
export const contract = contractFromJson<Contract>(contractJson);

// The guarded pg pool behind the Prisma 8 runtime. Exposed only for the
// dynamic-SQL escape hatch in lib/db-raw.ts: the runtime accepts encoded plans
// only, and a plan cannot be built from a dynamic SQL string. Kept on
// globalThis with the client so a dev-server hot reload keeps the same pool.
export function getPrisma8Pool(): Pool | null {
  return globalForPrisma.prisma8Pool ?? null;
}

const prisma8Log = {
  info: (event: unknown) => logger.info({ msg: "Prisma8", event }),
  warn: (event: unknown) => logger.warn({ msg: "Prisma8", event }),
  error: (event: unknown) => logger.error({ msg: "Prisma8", event }),
};

export const tradeNextDbGuard = createDbGuardMiddleware({ queryLog: enableQueryLog });

function createPrisma8Client() {
  const middleware = [tradeNextDbGuard as SqlMiddleware];
  const rejection = prisma8UrlRejection(databaseUrl);
  if (rejection) {
    // Do not hand prisma:// or prisma+postgres:// to the Prisma 8 runtime.
    logger.error({ msg: "Prisma8: unsupported database URL", reason: rejection });
    return postgres({ contract, middleware, log: prisma8Log });
  }

  // Cap per-instance pool size on Netlify so lambda fleets cannot exhaust the
  // role's connection limit (53300). PRISMA_DB_POOL_MAX overrides when set.
  const { max, min } = resolveDbPoolLimits(process.env, isNetlifyRuntime());

  const pool = guardPool(
    new Pool({
      connectionString: databaseUrl,
      max,
      min,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
      // Per-query deadline: middleware cannot abort an in-flight statement,
      // so the timeout is enforced by the driver (server + client side).
      statement_timeout: QUERY_TIMEOUT_MS,
      query_timeout: QUERY_TIMEOUT_MS,
    }),
  );

  globalForPrisma.prisma8Pool = pool;

  // pg's @types are duplicated under @prisma/orm-target-postgres; the runtime
  // package is the same pg, so only the type identity differs.
  return postgres({ contract, pg: pool as any, middleware, log: prisma8Log });
}

type Prisma8Client = ReturnType<typeof createPrisma8Client>;

export const prisma8: Prisma8Client = globalForPrisma.prisma8Client ?? createPrisma8Client();
export const db8 = prisma8;

// ─── Shared exports (consumed by lib/sqlite.ts, admin routes, tests) ──────
export * from "./db-guard";

// One runtime: the historical `prisma` / `db` names are the Prisma 8 client.
export const db = db8;
export const prisma = db8;

// Default export for backward compatibility
export default prisma;

// Only cache in dev/local to avoid issues in production
if (isDev) {
  globalForPrisma.prisma8Client = prisma8;
}
