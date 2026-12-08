import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { createAuditLog } from "@/lib/audit";

export const runtime = "nodejs";

const createUserSchema = z.object({
    name: z.string().min(1),
    email: z.string().email(),
    password: z.string().min(6),
    role: z.enum(['user', 'admin']).default('user')
});

const updateUserSchema = z.object({
    name: z.string().min(1).optional(),
    email: z.string().email().optional(),
    role: z.enum(['user', 'admin']).optional(),
    password: z.string().min(6).optional()
});

// GET - List all users
export async function GET() {
    try {
        const session = await auth();

        if (!session || !session.user || session.user.role !== 'admin') {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const users = await prisma.orm.public.User
            .select(
                "id",
                "name",
                "email",
                "role",
                "isVerified",
                "isBlocked",
                "telegramChatId",
                "telegramVerified",
                "createdAt",
                "updatedAt",
            )
            .orderBy((u) => u.createdAt.desc())
            .all();

        // `_count` has no direct Prisma 8 select equivalent: derive it in one pass.
        const [portfolioCounts, postCounts] = await Promise.all([
            prisma.orm.public.Portfolio
                .groupBy("userId")
                .aggregate((a) => ({ n: a.count() })),
            prisma.orm.public.Post
                .groupBy("authorId")
                .aggregate((a) => ({ n: a.count() })),
        ]);
        const portfolioMap = new Map(portfolioCounts.map((p) => [p.userId, p.n]));
        const postMap = new Map(postCounts.map((p) => [p.authorId, p.n]));

        return NextResponse.json(
            users.map((u) => ({
                ...u,
                _count: { portfolios: portfolioMap.get(u.id) ?? 0, posts: postMap.get(u.id) ?? 0 },
            })),
        );
    } catch (error) {
        console.error('Admin users GET error:', error);
        return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
    }
}

// POST - Create new user
export async function POST(req: Request) {
    try {
        const session = await auth();

        if (!session || !session.user || session.user.role !== 'admin') {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const body = await req.json();
        const validatedData = createUserSchema.parse(body);

        // Check if user already exists
        const existingUser = await prisma.orm.public.User.first({ email: validatedData.email });

        if (existingUser) {
            return NextResponse.json({ error: "User with this email already exists" }, { status: 400 });
        }

        // Hash password
        const hashedPassword = await bcrypt.hash(validatedData.password, 12);

        const user = await prisma.orm.public.User
            .select(
                "id",
                "name",
                "email",
                "role",
                "isVerified",
                "isBlocked",
                "createdAt",
            )
            .create({
                name: validatedData.name,
                email: validatedData.email,
                password: hashedPassword,
                role: validatedData.role,
                isVerified: true // Admin created users are verified by default
            });

        await createAuditLog({
            action: 'USER_CREATE',
            resource: 'User',
            resourceId: user.id.toString(),
            metadata: { email: user.email, role: user.role }
        });

        return NextResponse.json(user, { status: 201 });
    } catch (error) {
        if (error instanceof z.ZodError) {
            return NextResponse.json({ error: "Invalid input", details: error.issues }, { status: 400 });
        }
        console.error('Admin users POST error:', error);
        return NextResponse.json({ error: "Failed to create user" }, { status: 500 });
    }
}
