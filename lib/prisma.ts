// Prisma client singleton + DB guard.
//
// Transitional shape during the Prisma 7 → 8 migration (Plan 44, Phase 2):
// - `prisma8` / `db8` is the Prisma 8 runtime core built from the emitted
//   contract (`prisma/generated/contract.json`) with the DB guard implemented
//   as Prisma 8 middleware (beforeEncode / activityEnded).
// - `prisma` / `db` / the default export still expose the Prisma 7 client so
//   existing call sites keep compiling and running until Phase 3 migrates
//   them. Both paths share the counters / breaker / error recording in
//   lib/db-guard.ts, so their behavior cannot drift.
import { PrismaClient } from '@prisma/client';
import { withAccelerate } from '@prisma/extension-accelerate';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { SqlMiddleware } from '@prisma/orm-postgres/family-runtime';
import type { Contract } from '../prisma/generated/contract';
import contractJson from '../prisma/generated/contract.json';
import logger from './logger';
import { otelSetup } from './otel';
import {
  isPlanLimitBreakerOpen,
  PlanLimitOpenError,
} from './db-utils';
import {
  createDbGuardMiddleware,
  dbOpsCounter,
  guardPool,
  isAccelerateUrl,
  observeDbError,
  observeDbSuccess,
  prisma8UrlRejection,
  resolveDatabaseUrl,
  resolveQueryTimeoutMs,
  shouldRejectWriteOperation,
  tallyDbOperation,
  WRITE_BUDGET_CONFIG,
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
    useAccelerate: isAccelerateUrl(databaseUrl),
  });
}

// ─── Prisma 7 transitional client (removed in Plan 44 Phase 5) ────────────
type AccelerateClient = PrismaClient;

const globalForPrisma = globalThis as unknown as {
  prismaClient: AccelerateClient | undefined;
  prisma8Client: Prisma8Client | undefined;
};

let prismaClient: any;

try {
  if (isAccelerateUrl(databaseUrl)) {
    // Prisma Accelerate / Prisma Postgres URL. Extension order matters:
    // withAccelerate() first so the $allOperations guard wraps it.
    prismaClient = new PrismaClient({
      accelerateUrl: databaseUrl,
      ...(enableQueryLog ? { log: ["query" as const] } : {}),
    }).$extends(withAccelerate());
  } else {
    const pool = new Pool({
      connectionString: databaseUrl,
      max: 5,
      min: 1,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
    });
    const adapter = new PrismaPg(pool);
    prismaClient = new PrismaClient({
      adapter,
      ...(enableQueryLog ? { log: ["query" as const] } : {}),
    });
  }
} catch (error) {
  logger.error({ msg: "Prisma: Initialization failed", error: error instanceof Error ? error.message : String(error) });
  // Last resort fallback
  prismaClient = new PrismaClient({} as any);
}

// ─── Accelerate edge-cache compatibility placeholder ──────────────────────
// Prisma 8 has no Accelerate; the supported cache mechanism is the
// @prisma/orm-extension-middleware-cache middleware. This stays a pass-through
// so existing call sites compile unchanged. No Accelerate cache parity claimed.
export const ACCELERATE_CACHE_TTL =
  Number(process.env.PRISMA_ACCELERATE_CACHE_TTL) || 300; // 5 min default

/**
 * @deprecated No-op placeholder during the Prisma 8 migration. Previously
 * injected Accelerate `cacheStrategy`; Prisma 8 caching is middleware-based.
 * shortcut: arguments pass through unchanged, upgrade when call sites move to
 * the Prisma 8 cache middleware.
 */
export function withAccelerateCache<T extends (args: any) => any>(
  _strategy: { ttl: number; swr?: number; tags?: string[] },
) {
  return (args: Parameters<T>[0]): ReturnType<T> => args as ReturnType<T>;
}

// ─── Prisma 7 guard wiring (same behavior as the former $allOperations) ──
const WRITE_OPERATIONS = [
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
  "executeRaw",
  "executeRawUnsafe",
];

const QUERY_TIMEOUT_MS = resolveQueryTimeoutMs();

export class PrismaQueryTimeoutError extends Error {
  constructor(model: string, operation: string) {
    super(`Prisma query ${model}.${operation} timed out after ${QUERY_TIMEOUT_MS}ms`);
    this.name = "PrismaQueryTimeoutError";
  }
}

function withQueryTimeout<T>(promise: Promise<T>, model: string, operation: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new PrismaQueryTimeoutError(model, operation)),
      QUERY_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const extendedClient = (globalForPrisma.prismaClient ?? prismaClient).$extends({
  query: {
    $allOperations({ model, operation, args, query }: {
      model: string;
      operation: string;
      args: Record<string, unknown>;
      query: (args: Record<string, unknown>) => Promise<unknown>;
    }) {
      // Plan-limit circuit breaker — fail fast without hitting the database.
      if (isPlanLimitBreakerOpen()) {
        return Promise.reject(new PlanLimitOpenError()) as ReturnType<typeof query>;
      }

      const isWrite = WRITE_OPERATIONS.includes(operation);
      tallyDbOperation(isWrite ? "write" : "read");

      // Write budget guard — raw/execute operations are never blocked.
      if (isWrite && !operation.startsWith("executeRaw") && shouldRejectWriteOperation()) {
        const error = new Error(
          `DB write budget exceeded (${dbOpsCounter.writes}/${WRITE_BUDGET_CONFIG} writes today). Try again tomorrow or set DB_WRITE_BUDGET env.`,
        );
        logger.warn({
          msg: "DB write budget exceeded",
          writes: dbOpsCounter.writes,
          budget: WRITE_BUDGET_CONFIG,
          model,
          operation,
        });
        observeDbError(error, model ?? "?", operation);
        return Promise.reject(error) as ReturnType<typeof query>;
      }

      const result = query(args);
      if (typeof (result as Promise<unknown> | undefined)?.then === "function") {
        return withQueryTimeout(result as Promise<unknown>, model ?? "?", operation)
          .then((val) => {
            observeDbSuccess();
            return val;
          })
          .catch((err: unknown) => {
            // Skips benign P2002/23505 internally; trips the breaker only on a
            // genuine plan-limit hold (never on a bare timeout / blip).
            observeDbError(err, model ?? "?", operation);
            throw err;
          }) as ReturnType<typeof query>;
      }
      return result;
    },
  },
}) as AccelerateClient;

// ─── Prisma 8 runtime core (Plan 44, Phase 2) ─────────────────────────────
export const contract = contractFromJson<Contract>(contractJson);

// The guarded pg pool behind the Prisma 8 runtime. Exposed only for the
// dynamic-SQL escape hatch in lib/db-raw.ts: the runtime accepts encoded plans
// only, and a plan cannot be built from a dynamic SQL string.
let prisma8Pool: Pool | null = null;

export function getPrisma8Pool(): Pool | null {
  return prisma8Pool;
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

  const pool = guardPool(
    new Pool({
      connectionString: databaseUrl,
      max: 5,
      min: 1,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
      // Per-query deadline: middleware cannot abort an in-flight statement,
      // so the timeout is enforced by the driver (server + client side).
      statement_timeout: QUERY_TIMEOUT_MS,
      query_timeout: QUERY_TIMEOUT_MS,
    }),
  );

  prisma8Pool = pool;

  // pg's @types are duplicated under @prisma/orm-target-postgres; the runtime
  // package is the same pg, so only the type identity differs.
  return postgres({ contract, pg: pool as any, middleware, log: prisma8Log });
}

type Prisma8Client = ReturnType<typeof createPrisma8Client>;

export const prisma8: Prisma8Client = globalForPrisma.prisma8Client ?? createPrisma8Client();
export const db8 = prisma8;

// ─── Shared exports (consumed by lib/sqlite.ts, admin routes, tests) ──────
export * from "./db-guard";

export const db = globalForPrisma.prismaClient ?? extendedClient;
export const prisma = globalForPrisma.prismaClient ?? extendedClient;

// Default export for backward compatibility
export default prisma;

// Only cache in dev/local to avoid issues in production
if (isDev) {
  globalForPrisma.prismaClient = extendedClient;
  globalForPrisma.prisma8Client = prisma8;
}
