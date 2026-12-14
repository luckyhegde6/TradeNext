// app/api/admin/decision-engine-tuning/apply/route.ts
// Spec 50 POST apply: version-checked, reason-required, audited config write.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { writeTuningConfig } from "@/lib/services/decision-engine-tuning/persistence";
import { refreshRuntimeSnapshot } from "@/lib/services/decision-engine-tuning/runtimeConfig";

export const runtime = "nodejs";

const bodySchema = z.object({
  scope: z.enum(["daily", "swing"]),
  values: z.record(z.string(), z.number()),
  version: z.number().int().min(0),
  reason: z.string().min(1),
  confirm: z.literal(true),
});

export async function POST(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid request body",
        violations: parsed.error.issues.map((issue) => ({
          field: issue.path.join(".") || "body",
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  const { scope, values, version, reason } = parsed.data;
  const result = await writeTuningConfig({
    values,
    version,
    reason,
    adminId: guard.session.adminId,
    scope,
  });

  if (!result.ok) {
    const error = result.error;
    const code =
      error === "stale" || error === "disabled" || error === "read-failed" ? error : "invalid";
    await createAuditLog({
      userId: guard.session.adminId,
      userEmail: guard.session.adminEmail,
      action: "DECISION_TUNING_REJECTED",
      resource: "decision_engine_tuning",
      metadata: {
        scope,
        version,
        stage: "apply",
        code,
        violationCount: Array.isArray(error) ? error.length : 0,
      },
    });

    if (error === "stale") {
      logger.warn({ msg: "Decision tuning apply rejected: stale version", scope, version });
      return NextResponse.json({ success: false, error: "Stale version" }, { status: 409 });
    }
    if (error === "disabled") {
      logger.warn({ msg: "Decision tuning apply rejected: flag disabled", scope });
      return NextResponse.json(
        { success: false, error: "Decision engine tuning is disabled" },
        { status: 403 },
      );
    }
    if (error === "read-failed") {
      logger.error({ msg: "Decision tuning apply failed: persistence unavailable", scope });
      return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
    }
    logger.warn({ msg: "Decision tuning apply rejected: invalid values", scope });
    return NextResponse.json(
      { success: false, error: "Validation error", violations: error },
      { status: 400 },
    );
  }

  await createAuditLog({
    userId: guard.session.adminId,
    userEmail: guard.session.adminEmail,
    action: "DECISION_TUNING_APPLIED",
    resource: "decision_engine_tuning",
    metadata: {
      scope,
      version: result.value.version,
      paramSetId: result.value.currentParamSetId,
      reason: result.value.reason,
    },
  });

  // Local instance converges immediately; other instances within the TTL.
  await refreshRuntimeSnapshot(scope);

  logger.info({ msg: "Decision tuning applied", scope, version: result.value.version });
  return NextResponse.json({ success: true, data: result.value });
}
