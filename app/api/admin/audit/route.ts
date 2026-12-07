import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { z } from "zod";

export const runtime = "nodejs";

const createAuditSchema = z.object({
  userId: z.number().optional(),
  userEmail: z.string().optional(),
  action: z.enum([
    'API_CALL', 'USER_ACTION', 'PORTFOLIO_ACTION', 'NSE_CALL', 'LOGIN', 'LOGOUT', 'RATE_LIMIT',
    'AI_AGENT_TRIGGER', 'AI_AGENT_SUCCESS', 'AI_AGENT_FAILURE', 'AI_AGENT_FALLBACK',
    'SCREENER_RUN_START', 'SCREENER_RUN_COMPLETE', 'SCREENER_RUN_FAILED', 'SCREENER_DEDUP',
    'TELEGRAM_SUBSCRIBE', 'TELEGRAM_UNSUBSCRIBE', 'TELEGRAM_COMMAND', 'TELEGRAM_BROADCAST',
    'RECOMMENDATION_GENERATED', 'RECOMMENDATION_TARGET_ACHIEVED', 'RECOMMENDATION_STOP_LOSS_HIT', 'RECOMMENDATION_EXPIRED',
    'SYSTEM_HEALTH_CHECK', 'SYSTEM_ANOMALY_DETECTED', 'SYSTEM_PROVIDER_OUTAGE',
  ]),
  resource: z.string().optional(),
  resourceId: z.string().optional(),
  method: z.string().optional(),
  path: z.string().optional(),
  requestBody: z.any().optional(),
  responseStatus: z.number().optional(),
  responseTime: z.number().optional(),
  ipAddress: z.string().optional(),
  userAgent: z.string().optional(),
  metadata: z.any().optional(),
  nseEndpoint: z.string().optional(),
  errorMessage: z.string().optional(),
});

export async function GET(req: Request) {
  try {
    const session = await auth();
    if (!session || !session.user || session.user.role !== 'admin') {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');
    const userId = searchParams.get('userId');
    const resource = searchParams.get('resource');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '50');

    let query = prisma.orm.public.AuditLog;

    if (action) query = query.where({ action });
    if (userId) query = query.where({ userId: parseInt(userId) });
    if (resource) query = query.where({ resource });

    if (startDate) {
      const start = new Date(startDate);
      query = query.where((l) => l.createdAt.gte(start));
    }
    if (endDate) {
      const end = new Date(endDate);
      query = query.where((l) => l.createdAt.lte(end));
    }

    const [logs, total] = await Promise.all([
      query
        .orderBy((l) => l.createdAt.desc())
        .offset((page - 1) * limit)
        .limit(limit)
        .all(),
      query.aggregate((a) => ({ n: a.count() })),
    ]);

    return NextResponse.json({
      logs,
      pagination: {
        page,
        limit,
        total: total.n,
        totalPages: Math.ceil(total.n / limit),
      }
    });
  } catch (error) {
    console.error('Admin audit GET error:', error);
    return NextResponse.json({ error: "Failed to fetch audit logs" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session || !session.user || session.user.role !== 'admin') {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const validatedData = createAuditSchema.parse(body);

    const auditLog = await prisma.orm.public.AuditLog.create(validatedData);

    return NextResponse.json(auditLog, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid input", details: error.issues }, { status: 400 });
    }
    console.error('Admin audit POST error:', error);
    return NextResponse.json({ error: "Failed to create audit log" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await auth();
    if (!session || !session.user || session.user.role !== 'admin') {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const olderThan = searchParams.get('olderThan');

    if (!olderThan) {
      return NextResponse.json({ error: "olderThan parameter is required (ISO date)" }, { status: 400 });
    }

    const deleted = await prisma.orm.public.AuditLog
      .where((l) => l.createdAt.lt(new Date(olderThan)))
      .deleteAndCount();

    return NextResponse.json({ deleted });
  } catch (error) {
    console.error('Admin audit DELETE error:', error);
    return NextResponse.json({ error: "Failed to delete audit logs" }, { status: 500 });
  }
}
