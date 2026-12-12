// lib/services/decision-engine-tuning/metrics.ts
// Spec 50 §4D: read-only aggregate metrics. No per-version attribution exists
// today, so a requested paramSetId is honestly INSUFFICIENT DATA.

import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import {
  EXCLUDED_STATUSES,
  TERMINAL_STATUSES,
  type EvaluationMetrics,
  type SensitivityResult,
  type TuningScope,
} from "./types";

const HIT = "target_achieved";
const TERMINAL = new Set<string>(TERMINAL_STATUSES);
const EXCLUDED = new Set<string>(EXCLUDED_STATUSES);

interface Sample {
  status: string;
  returnPct: number | null;
}

function isEligible(s: Sample): boolean {
  return !EXCLUDED.has(s.status) && TERMINAL.has(s.status) && s.returnPct != null && Number.isFinite(s.returnPct);
}

function summarize(scope: TuningScope, samples: Sample[], paramSetId?: string): EvaluationMetrics {
  if (paramSetId) {
    return {
      scope,
      paramSetId,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "No paramSetId attribution exists on current rows; per-version performance cannot be computed.",
    };
  }
  const eligible = samples.filter(isEligible);
  if (eligible.length === 0) {
    return {
      scope,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "No eligible terminal rows with realized return.",
    };
  }
  const hits = eligible.filter((s) => s.status === HIT).length;
  const totalReturn = eligible.reduce((sum, s) => sum + (s.returnPct ?? 0), 0);
  return {
    scope,
    sampleCount: eligible.length,
    hitRate: hits / eligible.length,
    averageReturnPct: totalReturn / eligible.length,
    status: "ok",
    reason: "Aggregate only; not attributable to a parameter version.",
  };
}

/** Read-only Daily + Swing aggregate metrics from existing rows. Never throws. */
export async function computePerformanceMetrics(
  scope: TuningScope,
  paramSetId?: string,
): Promise<EvaluationMetrics> {
  if (paramSetId) return summarize(scope, [], paramSetId);
  try {
    let samples: Sample[];
    if (scope === "daily") {
      const rows = await db8.orm.public.RecommendationTracker
        .select("status", "entryPrice", "currentPrice")
        .all();
      samples = rows.map((r) => {
        const entry = Number(r.entryPrice);
        const current = r.currentPrice == null ? NaN : Number(r.currentPrice);
        const ret =
          Number.isFinite(entry) && entry > 0 && Number.isFinite(current) ? ((current - entry) / entry) * 100 : null;
        return { status: String(r.status), returnPct: ret };
      });
    } else {
      const rows = await db8.orm.public.SwingSignal
        .select("status", "returnPercent")
        .all();
      samples = rows.map((r) => ({
        status: String(r.status),
        returnPct: r.returnPercent == null ? null : Number(r.returnPercent),
      }));
    }
    return summarize(scope, samples);
  } catch (error) {
    logger.info({
      msg: "Decision tuning metrics unavailable",
      scope,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      scope,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "Metrics source unavailable.",
    };
  }
}

/** Sensitivity needs a real evaluator + replay/holdout data; none exists yet. */
export async function computeSensitivity(
  paramKey: string,
  scenario: string,
): Promise<SensitivityResult> {
  return {
    paramKey,
    scenario,
    points: [],
    status: "insufficient-data",
    reason: "No approved evaluator, replay, or holdout data; no synthetic series is produced.",
  };
}
