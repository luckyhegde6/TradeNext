import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";

// Optional numeric column: a number, a numeric string, or null.
const optionalNumeric = z
  .union([z.number().finite(), z.string().regex(/^-?\d+(\.\d+)?$/)])
  .nullable()
  .optional();

const createSchema = z.object({
  symbol: z.string().trim().min(1),
  targetPrice: optionalNumeric,
});

// Known fields validated; the rest pass through to keep the existing update behavior.
const updateSchema = z
  .object({
    id: z.string().min(1),
    symbol: z.string().trim().min(1).optional(),
    targetPrice: optionalNumeric,
    isActive: z.boolean().optional(),
  })
  .passthrough();

function invalidInput(error: z.ZodError) {
  return NextResponse.json(
    {
      error: "Invalid request body",
      details: error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
    },
    { status: 400 },
  );
}

// Prisma 8 encodes numeric columns from strings.
const NUMERIC_FIELDS = ["profitRangeMin", "profitRangeMax", "targetPrice"] as const;
function encodeNumericFields<T extends Record<string, any>>(data: T): T {
  const out: Record<string, any> = { ...data };
  for (const key of NUMERIC_FIELDS) {
    if (out[key] != null) out[key] = String(out[key]);
  }
  return out as T;
}

// GET — list all stock recommendations
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    const recs = await prisma.orm.public.StockRecommendation
      .orderBy((r) => r.createdAt.desc())
      .all();
    return NextResponse.json(recs);
  } catch {
    return NextResponse.json([]);
  }
}

// POST — create
export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    const body = await request.json();
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return invalidInput(parsed.error);
    const rec = await prisma.orm.public.StockRecommendation.create(
      encodeNumericFields({
        symbol: body.symbol?.toUpperCase() as string,
        entryRange: body.entryRange || null,
        shortTerm: body.shortTerm || null,
        longTerm: body.longTerm || null,
        intraday: body.intraday || null,
        recommendation: body.recommendation || "HOLD",
        analystRating: body.analystRating || null,
        profitRangeMin: body.profitRangeMin ?? null,
        profitRangeMax: body.profitRangeMax ?? null,
        targetPrice: body.targetPrice ?? null,
        analysis: body.analysis || null,
        imageUrl: body.imageUrl || null,
        isActive: true,
      }),
    );
    return NextResponse.json(rec);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Failed to create";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// PUT — update
export async function PUT(request: Request) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    const body = await request.json();
    if (!body.id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return invalidInput(parsed.error);
    const { id, ...data } = body;
    if (data.symbol) data.symbol = data.symbol.toUpperCase();
    const rec = await prisma.orm.public.StockRecommendation
      .where({ id })
      .update(encodeNumericFields(data));
    if (!rec) return NextResponse.json({ error: "Failed to update" }, { status: 500 });
    return NextResponse.json(rec);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Failed to update";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// DELETE — remove by ?id=
export async function DELETE(request: Request) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
    const deleted = await prisma.orm.public.StockRecommendation.where({ id }).delete();
    if (!deleted) return NextResponse.json({ error: "Failed to delete" }, { status: 500 });
    return NextResponse.json({ success: true });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Failed to delete";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
