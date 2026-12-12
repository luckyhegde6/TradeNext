// app/api/admin/decision-engine-tuning/validate/route.ts
// Spec 50 POST validate: Zod + bounds dry-run. Never writes.

import { NextResponse } from "next/server";
import { z } from "zod";
import logger from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { requireAdmin } from "@/lib/services/decision-engine-tuning/http";
import { getParamInventory } from "@/lib/services/decision-engine-tuning/paramInventory";
import { validateParamSet } from "@/lib/services/decision-engine-tuning/bounds";

export const runtime = "nodejs";

const bodySchema = z.object({
  scope: z.enum(["daily", "swing"]),
  values: z.record(z.string(), z.number()),
  version: z.number().int().min(0),
  reason: z.string().optional(),
});

function invalidBody(error: z.ZodError): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: "Invalid request body",
      violations: error.issues.map((issue) => ({
        field: issue.path.join(".") || "body",
        message: issue.message,
      })),
    },
    { status: 400 },
  );
}

export async function POST(req: Request): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  const { scope, values, version } = parsed.data;
  const inventory = getParamInventory(scope);
  const result = validateParamSet(values, inventory);

  await createAuditLog({
    userId: guard.session.adminId,
    userEmail: guard.session.adminEmail,
    action: "DECISION_TUNING_VALIDATED",
    resource: "decision_engine_tuning",
    metadata: {
      scope,
      version,
      paramCount: Object.keys(values).length,
      valid: result.ok,
      violationCount: result.ok ? 0 : result.error.length,
    },
  });

  if (!result.ok) {
    logger.warn({ msg: "Decision tuning validate rejected", scope, violations: result.error.length });
    return NextResponse.json(
      { success: false, error: "Validation error", violations: result.error },
      { status: 400 },
    );
  }

  const resolved = inventory
    .filter((param) => param.key in result.value)
    .map((param) => ({ ...param, current: result.value[param.key] }));

  return NextResponse.json({
    success: true,
    data: { valid: true, violations: [], resolved },
  });
}
