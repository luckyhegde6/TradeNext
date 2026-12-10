// lib/db-raw.ts
//
// Small, documented wrapper over the Prisma 8 raw lane (Plan 44 Phase 3).
// Keeps raw-SQL call sites on one reviewed pattern instead of ad-hoc casts:
//
//   fixed SQL + params : rawQueryPlan(codecs)`SELECT ... WHERE id = ${id}`
//   explicit codec     : codecParam(value, { codecId: 'pg/text@1' })
//   row plan           : db8.query(plan).toArray()
//   affected count     : rawExecutePlan`UPDATE ...`  → db8.execute(plan)
//   dynamic SQL        : dynamicRawQuery(sql, params) via the guarded pg pool
//
// Row plans are declared with codec ids so results stay typed. Dynamic SQL is
// the escape hatch for identifiers/table names that cannot be parameters; its
// VALUES are always parameterized.

import { db8, getPrisma8Pool } from "@/lib/prisma";

/** One declared raw column: a codec id or a codec id plus nullability. */
export interface RawColumnCodec {
  readonly codecId: string;
  readonly nullable?: boolean;
}

/** Declared result row for a raw query. */
export type RawRowCodecs = Record<string, string | RawColumnCodec>;

/** Structural view of the raw planner (the facade types are target-shaped). */
export interface RawPlanner {
  sql(strings: TemplateStringsArray, ...values: unknown[]): {
    returnsRow(codecs: RawRowCodecs): { build(): unknown };
    affectedCount(): { build(): unknown };
  };
}

function planner(): RawPlanner {
  return db8.raw as unknown as RawPlanner;
}

/**
 * Explicit-codec helper kept for call-site compatibility. Current Prisma 8
 * packages no longer expose a public `param()` helper; raw tagged templates infer
 * the codec, so pass the value through unchanged.
 */
export function codecParam(value: unknown, _codec: RawColumnCodec): unknown {
  return value;
}

/**
 * Tagged template that builds a row-returning raw plan:
 * ``rawQueryPlan({ id: 'pg/int4@1' })`SELECT id FROM t WHERE id = ${id}` ``.
 */
export function rawQueryPlan(codecs: RawRowCodecs) {
  return (strings: TemplateStringsArray, ...values: unknown[]): unknown =>
    planner().sql(strings, ...values).returnsRow(codecs).build();
}

/**
 * Tagged template that builds an affected-count raw plan (no RETURNING):
 * ``rawExecutePlan`UPDATE t SET x = ${x} WHERE id = ${id}` ``.
 */
export function rawExecutePlan(strings: TemplateStringsArray, ...values: unknown[]): unknown {
  return planner().sql(strings, ...values).affectedCount().build();
}

/** Run a row-returning raw plan. */
export function queryRaw<T = Record<string, unknown>>(plan: unknown): Promise<T[]> {
  return db8.query(plan as never).toArray() as Promise<T[]>;
}

/** Run an affected-count raw plan. */
export function executeRaw(plan: unknown): Promise<{ affectedRows: number }> {
  return db8.execute(plan as never);
}

/**
 * Escape hatch for DYNAMIC SQL (identifiers, table names, generated clauses).
 * Values stay parameterized. The Prisma 8 runtime only executes encoded plans
 * (codecs included), which cannot be built from a dynamic SQL string, so this
 * runs on the guarded pg pool: `$n` placeholders and Date/null/BigInt values
 * bind natively, and the pool acquires/releases the connection itself.
 */
export async function dynamicRawQuery<T = Record<string, unknown>>(
  sql: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const pool = getPrisma8Pool();
  if (!pool) throw new Error("Prisma 8 pg pool is not available for dynamic raw SQL");
  const result = await pool.query(sql, values as unknown[]);
  return result.rows as T[];
}

/**
 * Dynamic SQL that does not return rows; values stay parameterized.
 * Returns the number of affected rows (0 when the driver reports null).
 */
export async function dynamicRawExecute(sql: string, values: readonly unknown[] = []): Promise<number> {
  const pool = getPrisma8Pool();
  if (!pool) throw new Error("Prisma 8 pg pool is not available for dynamic raw SQL");
  const result = await pool.query(sql, values as unknown[]);
  return result.rowCount ?? 0;
}
