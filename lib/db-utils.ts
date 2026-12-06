// lib/db-utils.ts
//
// Shared DB resilience utilities for graceful degradation when the database
// is unavailable (e.g. Prisma Postgres plan limit exceeded).
//
// Recognises BOTH error shapes in the tree during the Prisma 7 → 8 migration:
// - Prisma 7: `PrismaClientKnownRequestError` (`code: 'P6003'`) / driver codes
// - Prisma 8: structured envelope (`{ code: 'DRIVER.CONNECTION_FAILED', category, severity }`)
//   and SQL driver errors (`{ kind: 'sql_query', sqlState: '23505', constraint, ... }`)

function isRecord(error: unknown): error is Record<string, unknown> {
  return typeof error === "object" && error !== null;
}

/** Error code across Prisma 7 (`P6003`) and Prisma 8 dotted envelopes (`DRIVER.CONNECTION_FAILED`). */
function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const code = error.code;
  if (typeof code === "string") return code;
  if (typeof code === "number") return String(code);
  return undefined;
}

/** Lower-cased message from any thrown value (not only `Error`). */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.toLowerCase();
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string") return message.toLowerCase();
  return "";
}

/** Lower-cased `name` if present; safe for plain Prisma-8 envelopes. */
function errorName(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name.toLowerCase() : "";
}

/** PostgreSQL SQLSTATE (Prisma 8 `SqlQueryError.sqlState`, or a 5-char driver `code`). */
function sqlStateOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const state = error.sqlState;
  if (typeof state === "string") return state;
  const code = errorCode(error);
  return code && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/**
 * Application-level unique-constraint conflicts (Prisma 7 `P2002`, Prisma 8 /
 * PostgreSQL `23505`) are handled by callers (e.g. leader election) and are
 * NOT database-health faults.
 */
export function isBenignUniqueConflict(error: unknown): boolean {
  if (!isRecord(error)) return false;
  return errorCode(error) === "P2002" || sqlStateOf(error) === "23505";
}


/**
 * Detect Prisma/PostgreSQL errors that indicate the database is unavailable:
 * - Plan limit exceeded (Prisma Postgres)
 * - Connection refused / timeout
 * - Too many connections
 * - Database does not exist
 * - Accelerate proxy errors (ECONNREFUSED, Invalid invocation, etc.)
 */
export function isDbUnavailableError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const msg = errorMessage(error);

  const code = errorCode(error);
  const state = sqlStateOf(error);
  const name = errorName(error);

  // --- message-based checks ---
  if (
    // Prisma Postgres hold: "There is a hold on your account. Reason: planLimitReached."
    msg.includes("hold on your account") ||
    msg.includes("planlimitreached") ||
    msg.includes("plan limit reached") ||
    msg.includes("plan limit") ||
    // NOTE: no bare `msg.includes("exceeded")` — too broad; would match benign
    // constraint/data errors (e.g. value-out-of-range "exceeds max") and
    // wrongly trip the plan-limit breaker. The plan-limit wording is covered
    // by the specific "plan limit" matches above.
    msg.includes("connection refused") ||
    msg.includes("connection timeout") ||
    msg.includes("too many connections") ||
    msg.includes("database does not exist") ||
    msg.includes("prisma postgres") ||
    msg.includes("operational") ||
    msg.includes("engine is not ready") ||
    msg.includes("prepared statement") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("econnaborted") ||
    msg.includes("socket hang up") ||
    msg.includes("invalid invocation") ||
    msg.includes("bad gateway") ||
    msg.includes("service unavailable") ||
    msg.includes("gateway timeout") ||
    msg.includes("request timeout") ||
    msg.includes("accelerate") ||
    msg.includes("proxy") ||
    msg.includes("tls") ||
    msg.includes("certificate") ||
    msg.includes("enotfound") ||
    msg.includes("getaddrinfo") ||
    msg.includes("network") ||
    msg.includes("fetch failed")
  ) {
    return true;
  }

  // --- Prisma 8 error shapes (structured envelope / SQL driver error) ---
  // DRIVER.* covers connection failures ("Postgres client is closed",
  // connect refused); BUDGET.TIME_EXCEEDED is the runtime's own deadline.
  if (typeof code === "string" && (code.startsWith("DRIVER.") || code === "BUDGET.TIME_EXCEEDED")) {
    return true;
  }
  if (
    state &&
    (state.startsWith("08") || // connection exception
      state === "53300" || // too many connections
      state === "57P01" || // admin shutdown
      state === "57P02" || // crash shutdown
      state === "57P03" || // cannot connect now
      state === "57014") // query canceled / statement timeout
  ) {
    return true;
  }

  // --- Prisma error codes ---
  if (
    code === "P6003" || // Prisma Postgres: account hold - planLimitReached
    code === "P1001" || // Prisma: can't reach database
    code === "P1017" || // Prisma: server closed connection
    code === "P2024" || // Prisma: timeout
    code === "P1000" || // Prisma: authentication failed
    code === "P1002" || // Prisma: DB server not reachable
    code === "P1003" || // Prisma: DB does not exist
    code === "P1008" || // Prisma: operations timed out
    code === "P1011" || // Prisma: error opening TLS connection
    code === "P1012" || // Prisma: schema error
    code === "P1013" || // Prisma: invalid database string
    code === "P1014" || // Prisma: model not found
    code === "P1016" || // Prisma: raw query failed
    code === "P1018" || // Prisma: disconnected
    code === "ECONNREFUSED" || // PrismaClientKnownRequestError
    code === "ECONNRESET" ||
    code === "ETIMEDOUT"
  ) {
    return true;
  }

  // --- Our own PrismaQueryTimeoutError (lib/prisma.ts) ---
  // A query that exceeded the 120s deadline almost always means the DB is
  // unreachable/hung (e.g. during a plan-limit hold the proxy blocks until
  // timeout). Treat as unavailable so fallback chains degrade to cached/empty.
  if (name.includes("prismaquerytimeout")) {
    return true;
  }

  // --- Our own PlanLimitOpenError (lib/prisma.ts circuit breaker) ---
  // A fail-fast rejection emitted when the breaker is open; callers should
  // still treat it as "DB unavailable" so fallback chains keep degrading.
  if (name.includes("planlimitopen")) {
    return true;
  }

  return false;
}

// ─── DB error classifier (v3.21.1) ──────────────────────────────────────────
// Maps an arbitrary thrown error to a coarse "type" used by the DB Health
// dashboard's per-type summary. Unlike isDbUnavailableError (a boolean gate),
// this is a full partition — EVERY error lands in exactly one bucket so the
// day-scoped counts are exhaustive. Pure + Prisma-free (unit-testable).
export type DbErrorType =
  | "plan_limit" // Prisma Postgres account hold (P6003 / planLimitReached)
  | "timeout" // per-query timeout, ETIMEDOUT, request/gateway timeout
  | "accelerate_proxy" // Accelerate proxy <-> Query Engine comms failures
  | "connection" // connection refused/reset, DNS, TLS, socket, fetch failed
  | "write_budget" // our own DB_WRITE_BUDGET guard rejection
  | "other"; // everything else (constraint violations, zod, plain errors)

export function classifyDbError(error: unknown): DbErrorType {
  if (typeof error !== "object" || error === null) return "other";
  const msg = errorMessage(error);

  const code = errorCode(error);
  const state = sqlStateOf(error);
  const name = errorName(error);

  // Prisma Postgres account hold — plan limit reached
  if (
    code === "P6003" ||
    msg.includes("hold on your account") ||
    msg.includes("planlimitreached") ||
    msg.includes("plan limit")
  ) {
    return "plan_limit";
  }

  // Our own write-budget guard rejection (lib/prisma.ts $allOperations).
  // Checked before timeout/connection so the message isn't mis-bucketed.
  if (msg.includes("write budget exceeded")) return "write_budget";

  // Timeouts (per-query PrismaQueryTimeoutError, P2024/P1008, ETIMEDOUT…)
  if (
    code === "P2024" ||
    code === "P1008" ||
    code === "ETIMEDOUT" ||
    code === "BUDGET.TIME_EXCEEDED" || // Prisma 8 runtime deadline
    state === "57014" || // statement timeout / query canceled
    name.includes("timeout") ||
    msg.includes("request timeout") ||
    msg.includes("gateway timeout")
  ) {
    return "timeout";
  }

  // Prisma Accelerate proxy <-> Query Engine comms failure
  // (the exact message seen on prod: "Accelerate experienced an error
  //  communicating with your Query Engine. Please contact Prisma support…")
  if (
    msg.includes("accelerate") ||
    msg.includes("invalid invocation") ||
    msg.includes("bad gateway") ||
    msg.includes("service unavailable") ||
    msg.includes("engine is not ready") ||
    msg.includes("query engine")
  ) {
    return "accelerate_proxy";
  }

  // Connection-level failures (refused/reset/aborted, DNS, TLS, socket…)
  if (
    (typeof code === "string" && code.startsWith("DRIVER.")) ||
    code === "P1001" ||
    code === "P1002" ||
    code === "P1017" ||
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "ECONNABORTED" ||
    msg.includes("connection refused") ||
    msg.includes("connection timeout") ||
    msg.includes("too many connections") ||
    msg.includes("database does not exist") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("econnaborted") ||
    msg.includes("socket hang up") ||
    msg.includes("prepared statement") ||
    msg.includes("operational") ||
    msg.includes("enotfound") ||
    msg.includes("getaddrinfo") ||
    msg.includes("tls") ||
    msg.includes("certificate") ||
    msg.includes("network") ||
    msg.includes("fetch failed")
  ) {
    return "connection";
  }

  // Benign app-level errors (constraint violations, validation, business
  // logic) belong to "other" — never a DB-outage bucket.
  return "other";
}

// ─── Plan-limit circuit breaker (v3.20.3) ────────────────────────────────────
// When the Prisma Postgres account is on HOLD (code P6003 / "planLimitReached"),
// EVERY operation blocks at the proxy until the per-query timeout — even reads
// and executeRaw (which the write-budget guard doesn't cover). That turns a
// plan-limited account into massive request latency + log flooding.
//
// This breaker, once a genuine hold is observed (P6003 / "the account is on
// hold"), short-circuits ALL subsequent ops to fail fast for a cooldown window,
// then lets ops flow again to test whether the hold has lifted. It deliberately
// does NOT trip on a bare timeout (v3.51.0) — see `isPlanLimitHoldError`. State
// lives on globalThis so it survives hot-reloads in dev and is shared across
// module graphs (mirrors lib/prisma.ts).
//
// These helpers are deliberately Prisma-free so they can be unit-tested
// without instantiating a PrismaClient.


const g = globalThis as any;

const PLAN_LIMIT_COOLDOWN_MS = Number(process.env.PLAN_LIMIT_COOLDOWN_MS) || 5 * 60_000;

export class PlanLimitOpenError extends Error {
  constructor() {
    super("Plan limit circuit breaker open — Prisma account likely on hold; failing fast");
    this.name = "PlanLimitOpenError";
  }
}

/**
 * Detect an error that indicates the Prisma Postgres account is on HOLD
 * (code P6003 / "planLimitReached" / "hold on your account") — the ONLY symptom
 * that should trip the plan-limit circuit breaker.
 *
 * v3.51.0 — a timeout is NO LONGER a hold. `PrismaQueryTimeoutError` (our own
 * 120s deadline) fires on a *healthy* DB whenever the Accelerate proxy is slow,
 * which matches `isDbUnavailableError` too; treating it as a hold latched the
 * 5-minute global freeze on transient latency (split leadership → duplicate
 * work). A transient timeout now degrades per-query (via
 * `isDbUnavailableError`) instead of freezing the whole app. A real hold still
 * trips the breaker, because the proxy returns P6003/"hold on your account".
 */
export function isPlanLimitHoldError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;

  const code = errorCode(error);
  const msg = errorMessage(error);
  return (
    code === "P6003" ||
    msg.includes("hold on your account") ||
    msg.includes("planlimitreached")
  );
}

export function isPlanLimitBreakerOpen(): boolean {
  const openAt = g.__planLimitOpenAt as number | undefined;
  return typeof openAt === "number" && Date.now() - openAt < PLAN_LIMIT_COOLDOWN_MS;
}

export function openPlanLimitBreaker(): void {
  g.__planLimitOpenAt = Date.now();
}

export function closePlanLimitBreaker(): void {
  g.__planLimitOpenAt = null;
}

export function getPlanLimitBreakerStatus(): {
  open: boolean;
  cooldownMs: number;
  openedAt: number | null;
} {
  return {
    open: isPlanLimitBreakerOpen(),
    cooldownMs: PLAN_LIMIT_COOLDOWN_MS,
    openedAt: g.__planLimitOpenAt ?? null,
  };
}

// Test hook — reset breaker state deterministically between tests.
export function resetPlanLimitBreaker(): void {
  closePlanLimitBreaker();
}