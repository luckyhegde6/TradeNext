// lib/services/decision-engine-tuning/http.ts
// Shared admin guard for the five Spec 50 routes (401 unauthenticated, 403 non-admin).

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

export type AdminSession = { adminId: number; adminEmail?: string };

export async function requireAdmin(): Promise<
  { ok: true; session: AdminSession } | { ok: false; response: NextResponse }
> {
  const session = await auth();
  if (!session?.user) {
    return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (session.user.role !== "admin") {
    return { ok: false, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return {
    ok: true,
    session: {
      adminId: session.user.id ? parseInt(session.user.id) : 0,
      adminEmail: session.user.email ?? undefined,
    },
  };
}
