import { NextResponse } from 'next/server';
import { db8 } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import logger from '@/lib/logger';
import { isDbUnavailableError } from '@/lib/db-utils';

export const dynamic = 'force-dynamic';

export async function GET() {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const userId = Number(session.user.id);

        const notifications = await db8.orm.public.Notification
            .where({ userId })
            .orderBy((n) => n.createdAt.desc())
            .limit(20)
            .all();

        const unreadCount = (
            await db8.orm.public.Notification
                .where({ userId, isRead: false })
                .aggregate((a) => ({ n: a.count() }))
        ).n;

        return NextResponse.json({ notifications, unreadCount });
    } catch (err) {
        // v3.20.3: a DB-unavailable error (plan-limit hold / breaker open) is an
        // EXPECTED, already-handled condition — don't spam a stack trace on every
        // request. The circuit breaker + dbErrors ring buffer already record it.
        if (!isDbUnavailableError(err)) {
            logger.warn({ msg: 'Notifications API error', error: err instanceof Error ? err.message : String(err) });
        }
        // Degrade gracefully — return empty instead of 500
        return NextResponse.json({
            notifications: [],
            unreadCount: 0,
            warning: "Notifications unavailable — database may be offline",
        }, { status: 200 });
    }
}
