// app/api/admin/decision-engine-tuning/rollback/route.ts
// Spec 50 POST rollback: restore a known-good param set as a new version.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { rollbackTuningConfig } from "@/lib/services/decision-engine-tuning/persistence";
import { refreshRuntimeSnapshot } from "@/lib/services/decision-engine-tuning/runtimeConfig";

export const runtime = "nodejs";

const bodySchema = z.object({
  scope: z.enum(["daily", "swing"]),
  targetParamSetId: z.string().min(1),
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

  const { scope, targetParamSetId, version, reason } = parsed.data;
  const result = await rollbackTuningConfig({
    scope,
    targetParamSetId,
    version,
    reason,
    adminId: guard.session.adminId,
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
        targetParamSetId,
        stage: "rollback",
        code,
        violationCount: Array.isArray(error) ? error.length : 0,
      },
    });

    if (error === "stale") {
      logger.warn({ msg: "Decision tuning rollback rejected: stale version", scope, version });
      return NextResponse.json({ success: false, error: "Stale version" }, { status: 409 });
    }
    if (error === "disabled") {
      logger.warn({ msg: "Decision tuning rollback rejected: flag disabled", scope });
      return NextResponse.json(
        { success: false, error: "Decision engine tuning is disabled" },
        { status: 403 },
      );
    }
    if (error === "read-failed") {
      logger.error({ msg: "Decision tuning rollback failed: persistence unavailable", scope });
      return NextResponse.json({ success: false, error: "Service unavailable" }, { status: 502 });
    }
    logger.warn({ msg: "Decision tuning rollback rejected: invalid target", scope });
    return NextResponse.json(
      { success: false, error: "Validation error", violations: error },
      { status: 400 },
    );
  }

  await createAuditLog({
    userId: guard.session.adminId,
    userEmail: guard.session.adminEmail,
    action: "DECISION_TUNING_ROLLED_BACK",
    resource: "decision_engine_tuning",
    metadata: {
      scope,
      targetParamSetId,
      version: result.value.version,
      paramSetId: result.value.currentParamSetId,
      reason: result.value.reason,
    },
  });

  // Local instance converges immediately; other instances within the TTL.
  await refreshRuntimeSnapshot(scope);

  logger.info({ msg: "Decision tuning rolled back", scope, version: result.value.version });
  return NextResponse.json({ success: true, data: result.value });
}
