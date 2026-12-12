import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { or } from "@prisma/orm-postgres/orm-client";
import { getSqliteFallback } from "@/lib/sqlite";
import { createAuditLog } from "@/lib/audit";
import {
  getOutboundNotificationById,
  getOutboundNotifications,
  updateOutboundNotificationStatus,
} from "@/lib/services/outboundNotificationService";
import { sendAlertToUser } from "@/lib/services/telegramBotService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isAdmin(session: any) {
  return session?.user?.role === "admin";
}

const dateString = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Invalid date");

const listQuerySchema = z.object({
  id: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  notificationType: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
  chatId: z.string().min(1).optional(),
  search: z.string().optional(),
  q: z.string().optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  limit: z.coerce.number().int().min(1).transform((n) => Math.min(500, n)).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

const patchBodySchema = z.object({
  action: z.string().transform((v) => v.toLowerCase()).optional(),
  id: z.string().min(1).optional(),
  ids: z.array(z.string().min(1)).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    if (!isAdmin(session)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const parsedQuery = listQuerySchema.safeParse(Object.fromEntries(searchParams.entries()));
    if (!parsedQuery.success) {
      return NextResponse.json({ error: "Invalid query parameters" }, { status: 400 });
    }
    const query = parsedQuery.data;
    if (query.id) {
      const item = await getOutboundNotificationById(query.id);
      if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });
      return NextResponse.json({ item });
    }

    const filters = {
      channel: query.channel,
      status: query.status,
      notificationType: query.notificationType ?? query.type,
      source: query.source,
      chatId: query.chatId,
      search: query.search ?? query.q,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    };

    const sqlite = getSqliteFallback();
    let items: any[] = [];
    let total = 0;

    if (sqlite) {
      items = sqlite.getOutboundNotifications(filters as any) as any[];
      total = sqlite.countOutboundNotifications(filters as any);
    } else {
      let filtered = prisma.orm.public.OutboundNotification;
      const { channel, status, notificationType, source, chatId, search, from, to } = filters;
      if (channel) filtered = filtered.where({ channel });
      if (status) filtered = filtered.where({ status });
      if (notificationType) filtered = filtered.where({ notificationType });
      if (source) filtered = filtered.where({ source });
      if (chatId) filtered = filtered.where((r) => r.chatId.like(`%${chatId}%`));      if (from) {
        const fromDate = new Date(from);
        filtered = filtered.where((r) => r.createdAt.gte(fromDate));
      }
      if (to) {
        const toDate = new Date(to);
        filtered = filtered.where((r) => r.createdAt.lte(toDate));
      }
      if (search) {
        const s = `%${search}%`;
        filtered = filtered.where((r) =>
          or(
            r.title.ilike(s),
            r.message.ilike(s),
            r.chatId.ilike(s),
            r.notificationType.ilike(s),
            r.source.ilike(s),
            r.error.ilike(s),
          )
        );
      }
      const [rows, count] = await Promise.all([
        filtered
          .orderBy((r) => r.createdAt.desc())
          .limit(filters.limit)
          .offset(filters.offset)
          .all(),
        filtered.aggregate((a) => ({ n: a.count() })),
      ]);
      items = rows;
      total = count.n;
    }

    // Summary counts (best-effort from current page/filter scope-lite)
    const byStatus: Record<string, number> = {};
    for (const it of items) {
      const s = String(it.status || "unknown");
      byStatus[s] = (byStatus[s] || 0) + 1;
    }

    return NextResponse.json({ items, total, limit: filters.limit, offset: filters.offset, byStatus });
  } catch (error) {
    console.error("Admin notifications GET error:", error);
    return NextResponse.json({ error: "Failed to fetch outbound notifications" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await auth();
    if (!isAdmin(session)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const parsedBody = patchBodySchema.safeParse(body);
    if (!parsedBody.success) {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    const action = parsedBody.data.action;
    const ids: string[] = parsedBody.data.ids?.length
      ? parsedBody.data.ids
      : parsedBody.data.id
        ? [parsedBody.data.id]
        : [];

    if (!action) return NextResponse.json({ error: "action is required" }, { status: 400 });
    if (ids.length === 0) return NextResponse.json({ error: "id or ids is required" }, { status: 400 });

    const adminId = session?.user?.id ? parseInt(session.user.id) : undefined;
    const adminEmail = session?.user?.email;
    const results: Array<{ id: string; ok: boolean; status?: string; error?: string }> = [];

    for (const id of ids) {
      const item = await getOutboundNotificationById(id);
      if (!item) {
        results.push({ id, ok: false, error: "Not found" });
        continue;
      }

      try {
        if (action === "cancel") {
          if (["sent", "delivered"].includes(String(item.status))) {
            results.push({ id, ok: false, error: `Cannot cancel ${item.status}` });
            continue;
          }
          await updateOutboundNotificationStatus(id, { status: "cancelled", cancelledAt: new Date(), metadata: { ...(item.metadata || {}), cancelledBy: adminEmail || adminId || "admin" } });
          await createAuditLog({ userId: adminId, userEmail: adminEmail, action: "ADMIN_OUTBOUND_NOTIFICATION_CANCEL", resource: "outbound_notification", resourceId: id, metadata: { previousStatus: item.status } });
          results.push({ id, ok: true, status: "cancelled" });
          continue;
        }

        if (action === "retry") {
          // Best-effort retry: currently supported for Telegram records with chatId+message.
          if (String(item.channel).toLowerCase() !== "telegram" || !item.chatId) {
            await updateOutboundNotificationStatus(id, {
              status: "retry_requested",
              metadata: { ...(item.metadata || {}), retryRequestedBy: adminEmail || adminId || "admin", retryRequestedAt: new Date().toISOString() },
            });
            await createAuditLog({ userId: adminId, userEmail: adminEmail, action: "ADMIN_OUTBOUND_NOTIFICATION_RETRY_REQUESTED", resource: "outbound_notification", resourceId: id, metadata: { channel: item.channel, status: item.status } });
            results.push({ id, ok: true, status: "retry_requested" });
            continue;
          }

          const text = String(item.message || "");
          const ok = await sendAlertToUser(String(item.chatId), String(item.title || "Notification"), text, undefined, {
            prependTitle: false,
            notificationType: String(item.notificationType || "retry_notification"),
            source: "admin_notifications_retry",
            triggeredBy: `admin:${adminEmail || adminId || "admin"}`,
            recipientType: String(item.recipientType || "chat"),
            recipientId: item.recipientId ? String(item.recipientId) : String(item.chatId),
            metadata: { ...(item.metadata || {}), retriedFromId: id },
          });

          await updateOutboundNotificationStatus(id, {
            status: ok ? "sent" : "failed",
            attemptCount: Number(item.attemptCount || 0) + 1,
            lastAttemptAt: new Date(),
            sentAt: ok ? new Date() : ((item.sentAt as string | Date | null | undefined) ?? null),
            error: ok ? null : "Retry send failed",
            metadata: { ...(item.metadata || {}), lastRetryBy: adminEmail || adminId || "admin", lastRetryOk: ok },
          });
          await createAuditLog({ userId: adminId, userEmail: adminEmail, action: "ADMIN_OUTBOUND_NOTIFICATION_RETRY", resource: "outbound_notification", resourceId: id, metadata: { ok } });
          results.push({ id, ok: true, status: ok ? "sent" : "failed" });
          continue;
        }

        return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
      } catch (e: any) {
        results.push({ id, ok: false, error: e?.message || String(e) });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    return NextResponse.json({ success: okCount > 0, action, results, okCount, total: ids.length });
  } catch (error) {
    console.error("Admin notifications PATCH error:", error);
    return NextResponse.json({ error: "Failed to update outbound notifications" }, { status: 500 });
  }
}
