import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { z } from "zod";

export const runtime = "nodejs";

const updateUserSchema = z.object({
    name: z.string().min(1).optional(),
    email: z.string().email().optional(),
    role: z.enum(['user', 'admin']).optional(),
    password: z.string().min(6).optional(),
    isVerified: z.boolean().optional(),
    isBlocked: z.boolean().optional(),
    telegramChatId: z.string().nullable().optional(),
    telegramVerified: z.boolean().optional()
});

// GET - Get specific user details
export async function GET(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();

        if (!session || !session.user || session.user.role !== 'admin') {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { id } = await params;
        const userId = parseInt(id);

        if (isNaN(userId)) {
            return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
        }

        const user = await prisma.orm.public.User
            .select(
                "id",
                "name",
                "email",
                "role",
                "isVerified",
                "isBlocked",
                "createdAt",
                "updatedAt",
            )
            .include("portfolios", (p) => p.include("transactions"))
            .include("posts", (p) =>
                p
                    .select("id", "title", "createdAt")
                    .orderBy((x) => x.createdAt.desc())
                    .limit(5)
            )
            .first({ id: userId });

        if (!user) {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        // `_count` has no direct Prisma 8 select equivalent: derive it.
        const postsCount = (
            await prisma.orm.public.Post
                .where({ authorId: userId })
                .aggregate((a) => ({ n: a.count() }))
        ).n;

        return NextResponse.json({
            ...user,
            _count: { portfolios: user.portfolios.length, posts: postsCount },
        });
    } catch (error) {
        console.error('Admin user GET error:', error);
        return NextResponse.json({ error: "Failed to fetch user" }, { status: 500 });
    }
}

// PUT - Update specific user
export async function PUT(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();

        if (!session || !session.user || session.user.role !== 'admin') {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { id } = await params;
        const userId = parseInt(id);

        if (isNaN(userId)) {
            return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
        }

        const body = await req.json();
        const validatedData = updateUserSchema.parse(body);

        // Prepare update data
        const updateData: any = {};
        if (validatedData.name !== undefined) updateData.name = validatedData.name;
        if (validatedData.email !== undefined) updateData.email = validatedData.email;
        if (validatedData.role !== undefined) updateData.role = validatedData.role;
        if (validatedData.isVerified !== undefined) updateData.isVerified = validatedData.isVerified;
        if (validatedData.isBlocked !== undefined) updateData.isBlocked = validatedData.isBlocked;
        if (validatedData.telegramChatId !== undefined) updateData.telegramChatId = validatedData.telegramChatId;
        if (validatedData.telegramVerified !== undefined) updateData.telegramVerified = validatedData.telegramVerified;
        if (validatedData.password) {
            updateData.password = await bcrypt.hash(validatedData.password, 12);
        }

        const user = await prisma.orm.public.User
            .select(
                "id",
                "name",
                "email",
                "role",
                "isVerified",
                "isBlocked",
                "updatedAt",
            )
            .where({ id: userId })
            .update(updateData);

        if (!user) {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        return NextResponse.json(user);
    } catch (error) {
        if (error instanceof z.ZodError) {
            return NextResponse.json({ error: "Invalid input", details: error.issues }, { status: 400 });
        }
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }
        console.error('Admin user PUT error:', error);
        return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
    }
}

// DELETE - Delete specific user
export async function DELETE(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();

        if (!session || !session.user || session.user.role !== 'admin') {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { id } = await params;
        const userId = parseInt(id);

        if (isNaN(userId)) {
            return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
        }

        // Prevent deleting self
        if (parseInt(session.user.id) === userId) {
            return NextResponse.json({ error: "Cannot delete your own account" }, { status: 400 });
        }

        // Check if user exists
        const user = await prisma.orm.public.User.first({ id: userId });

        if (!user) {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        // Delete user (cascade will handle related data)
        await prisma.orm.public.User.where({ id: userId }).delete();

        return NextResponse.json({ message: "User deleted successfully" });
    } catch (error) {
        console.error('Admin user DELETE error:', error);
        return NextResponse.json({ error: "Failed to delete user" }, { status: 500 });
    }
}
