import { NextResponse } from 'next/server';
import { db8 } from '@/lib/prisma';
import { or } from '@prisma/orm-postgres/orm-client';
import { auth } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const userId = Number(session.user.id);
        const isAdmin = session.user.role === 'admin';

        // 1. Personal Notifications (for all users)
        const notifications = await db8.orm.public.Notification
            .where({ userId })
            .orderBy((n) => n.createdAt.desc())
            .limit(50)
            .all();

        const unreadCount = (
            await db8.orm.public.Notification
                .where({ userId, isRead: false })
                .aggregate((a) => ({ n: a.count() }))
        ).n;

        // 2. Fetch active admin announcements (for all users)
        const announcements = await db8.orm.public.AdminAnnouncement
            .where({ isActive: true })
            .orderBy((a) => a.createdAt.desc())
            .limit(10)
            .all();

        // 3. System-wide updates (for admins only)
        let systemUpdates: any[] = [];
        let workerTasks: any[] = [];

        if (isAdmin) {
            // Fetch recent worker tasks
            workerTasks = await db8.orm.public.WorkerTask
                .orderBy((t) => t.createdAt.desc())
                .limit(20)
                .include("events", (events) =>
                    events.orderBy((e) => e.createdAt.desc()).limit(5),
                )
                .all();

            // Fetch important audit logs (errors, anomalies)
            const auditLogs = await db8.orm.public.AuditLog
                .where((l) =>
                    or(
                        l.action.in(['NSE_CALL', 'RATE_LIMIT', 'LOGIN_FAILURE']),
                        l.errorMessage.isNotNull(),
                    ),
                )
                .orderBy((l) => l.createdAt.desc())
                .limit(20)
                .all();

            // Combine into systemUpdates for the feed
            systemUpdates = [
                ...auditLogs.map(log => ({
                    id: `audit-${log.id}`,
                    type: 'system_log',
                    title: log.action,
                    message: log.errorMessage || `Action: ${log.action} on ${log.resource || 'unknown'}`,
                    status: log.errorMessage ? 'error' : 'info',
                    createdAt: log.createdAt,
                    metadata: log.metadata
                }))
            ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        }

        return NextResponse.json({
            notifications,
            unreadCount,
            announcements,
            workerTasks: isAdmin ? workerTasks : [],
            systemUpdates: isAdmin ? systemUpdates : [],
            isAdmin
        });
    } catch (err) {
        console.error('Updates API error:', err);
        return NextResponse.json({ error: "Failed to fetch updates" }, { status: 500 });
    }
}
