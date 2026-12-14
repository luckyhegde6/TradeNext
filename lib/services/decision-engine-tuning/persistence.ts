// lib/services/decision-engine-tuning/persistence.ts
// Spec 50 §4C + Spec 54 T1: Secret.metadata KV persistence with optimistic
// versioning, now scope-keyed ({ shapeVersion: 2, scopes: { daily, swing } })
// so a Daily apply can never supersede the Swing active set. No schema change;
// unknown secrets are never read or printed.

import { randomUUID } from "crypto";
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { validateParamSet } from "./bounds";
import { getParamInventory } from "./paramInventory";
import {
  TUNING_MAX_PARAM_SETS,
  TUNING_SECRET_NAME,
  TUNING_SHAPE_VERSION,
  type ParamSet,
  type Result,
  type ScopedTuningState,
  type TuningConfig,
  type TuningError,
  type TuningScope,
} from "./types";

const SCOPES: TuningScope[] = ["daily", "swing"];
/** Feature flag: default disabled. Read the env at call time (no env file change). */
export function isTuningEnabled(): boolean {
  return process.env.DECISION_ENGINE_TUNING_ENABLED === "true";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidConfig(v: unknown): v is TuningConfig {
  if (!isRecord(v)) return false;
  if (typeof v.version !== "number" || !Number.isFinite(v.version)) return false;
  if (!isRecord(v.values)) return false;
  if (!isRecord(v.paramSets)) return false;
  return v.currentParamSetId === null || typeof v.currentParamSetId === "string";
}

function emptyConfig(): TuningConfig {
  return {
    currentParamSetId: null,
    paramSets: {},
    version: 0,
    values: {},
    baselineId: null,
    reason: "",
    createdBy: 0,
    createdAt: new Date().toISOString(),
    status: "empty",
  };
}

function emptyState(): ScopedTuningState {
  return {
    shapeVersion: TUNING_SHAPE_VERSION,
    scopes: { daily: emptyConfig(), swing: emptyConfig() },
  };
}

/** Metadata is JSON; clone so the two migrated scopes never share references. */
function cloneConfig(config: TuningConfig): TuningConfig {
  return JSON.parse(JSON.stringify(config)) as TuningConfig;
}

/**
 * Accept both shapes:
 *  - shapeVersion 2 -> per-scope configs (missing/invalid scope becomes empty)
 *  - legacy flat config -> copied into BOTH scopes (never discarded)
 */
function normalizeState(metadata: unknown): ScopedTuningState | null {
  if (!isRecord(metadata)) return null;

  if (metadata.shapeVersion === TUNING_SHAPE_VERSION) {
    if (!isRecord(metadata.scopes)) return null;
    const scopes = metadata.scopes;
    return {
      shapeVersion: TUNING_SHAPE_VERSION,
      scopes: {
        daily: isValidConfig(scopes.daily) ? cloneConfig(scopes.daily) : emptyConfig(),
        swing: isValidConfig(scopes.swing) ? cloneConfig(scopes.swing) : emptyConfig(),
      },
    };
  }

  if (isValidConfig(metadata)) {
    // Legacy single-scope shape: the same active set applies to every scope
    // the params affect (all of them today), so copy it into both.
    return {
      shapeVersion: TUNING_SHAPE_VERSION,
      scopes: { daily: cloneConfig(metadata), swing: cloneConfig(metadata) },
    };
  }

  return null;
}

/** Read the full scoped state (migrated in memory); null when missing/invalid/DB error. Never throws. */
async function readTuningState(): Promise<ScopedTuningState | null> {
  try {
    const row = await db8.orm.public.Secret.where({ name: TUNING_SECRET_NAME }).first();
    if (!row?.metadata) return null;
    return normalizeState(row.metadata);
  } catch (error) {
    logger.error({
      msg: "Decision tuning config read failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Read one scope's config (defaults to daily for pre-Spec-54 callers). */
export async function readTuningConfig(scope: TuningScope = "daily"): Promise<TuningConfig | null> {
  const state = await readTuningState();
  return state ? state.scopes[scope] : null;
}

export interface WriteTuningInput {
  values: Record<string, unknown>;
  version: number;
  reason: string;
  adminId: number;
  scope?: TuningScope;
}

export type WriteError = TuningError[] | "stale" | "disabled" | "read-failed";

/** Keep the newest N sets per scope (plus the active one); history is human-applied. */
function pruneParamSets(sets: Record<string, ParamSet>, currentId: string | null): Record<string, ParamSet> {
  const ids = Object.keys(sets);
  if (ids.length <= TUNING_MAX_PARAM_SETS) return sets;
  const keep = new Set(
    ids
      .sort((a, b) => (sets[b]?.version ?? 0) - (sets[a]?.version ?? 0))
      .slice(0, TUNING_MAX_PARAM_SETS),
  );
  if (currentId) keep.add(currentId);
  return Object.fromEntries(Object.entries(sets).filter(([id]) => keep.has(id)));
}

/**
 * Validate + persist a new active param set in ONE scope.
 * Stale version -> "stale" (known-good config unchanged); flag off -> "disabled".
 */
export async function writeTuningConfig(
  input: WriteTuningInput,
): Promise<Result<TuningConfig, WriteError>> {
  if (!isTuningEnabled()) return { ok: false, error: "disabled" };
  if (!input.reason?.trim()) {
    return { ok: false, error: [{ field: "reason", message: "A reason is required" }] };
  }
  const scope = input.scope ?? "daily";

  const validated = validateParamSet(input.values, getParamInventory(scope));
  if (!validated.ok) return { ok: false, error: validated.error };

  try {
    // Locked read + write in one transaction: concurrent applies at the same
    // scope version cannot both pass the optimistic check (lost update).
    const outcome = await db8.transaction(async (tx) => {
      const row = await tx.orm.public.Secret.where({ name: TUNING_SECRET_NAME }).forUpdate().first();
      const state = row?.metadata ? normalizeState(row.metadata) : null;
      const scoped = state ?? emptyState();
      const current = scoped.scopes[scope];
      if (input.version !== current.version) return { stale: true as const };

      const id = randomUUID();
      const now = new Date().toISOString();
      const nextVersion = current.version + 1;
      const paramSet: ParamSet = {
        id,
        version: nextVersion,
        values: validated.value,
        baselineId: current.currentParamSetId,
        reason: input.reason.trim(),
        createdBy: input.adminId,
        createdAt: now,
        status: "active",
      };
      const previousSet = current.currentParamSetId
        ? current.paramSets[current.currentParamSetId]
        : null;
      const previous = previousSet ? { ...previousSet, status: "superseded" as const } : null;
      const nextScope: TuningConfig = {
        currentParamSetId: id,
        paramSets: pruneParamSets(
          {
            ...current.paramSets,
            ...(previous ? { [previous.id]: previous } : {}),
            [id]: paramSet,
          },
          id,
        ),
        version: nextVersion,
        values: validated.value,
        baselineId: paramSet.baselineId,
        reason: paramSet.reason,
        createdBy: input.adminId,
        createdAt: now,
        status: "active",
      };
      // Only the requested scope changes; the other scope keeps its identity.
      const next: ScopedTuningState = {
        shapeVersion: TUNING_SHAPE_VERSION,
        scopes: { ...scoped.scopes, [scope]: nextScope },
      };

      if (row) {
        await tx.orm.public.Secret.where({ id: row.id }).update({
          metadata: next as never,
          updatedAt: new Date(),
        });
      } else {
        await tx.orm.public.Secret.create({
          name: TUNING_SECRET_NAME,
          type: "config",
          value: "stored_in_metadata",
          hint: "Decision Engine Tuning runtime parameters",
          metadata: next as never,
        });
      }
      return { stale: false as const, value: nextScope };
    });

    return outcome.stale ? { ok: false, error: "stale" } : { ok: true, value: outcome.value };
  } catch (error) {
    logger.error({
      msg: "Decision tuning config write failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, error: "read-failed" };
  }
}

export interface RollbackInput {
  targetParamSetId: string;
  version: number;
  reason: string;
  adminId: number;
  scope?: TuningScope;
}

/** Restore a previous known-good set as a NEW version, inside its own scope only. */
export async function rollbackTuningConfig(
  input: RollbackInput,
): Promise<Result<TuningConfig, WriteError>> {
  const scope = input.scope ?? "daily";
  const existing = await readTuningConfig(scope);
  if (!existing) return { ok: false, error: "stale" };
  const target = existing.paramSets[input.targetParamSetId];
  if (!target) {
    return { ok: false, error: [{ field: "targetParamSetId", message: "Unknown param set" }] };
  }
  return writeTuningConfig({
    values: target.values,
    version: input.version,
    reason: input.reason || `Rollback to ${target.id}`,
    adminId: input.adminId,
    scope,
  });
}
