import { db8 } from "@/lib/prisma";

export interface User {
    id: number;
    name: string | null;
    email: string;
    createdAt: Date;
}

export async function getAllUsers(): Promise<User[]> {
    return await db8.orm.public.User
        .select("id", "name", "email", "createdAt")
        .orderBy((u) => u.createdAt.desc())
        .all();
}

export async function getPaginatedUsers(page: number = 1, limit: number = 20): Promise<{ users: User[]; total: number; totalPages: number }> {
    const offset = (page - 1) * limit;

    const [users, total] = await Promise.all([
        db8.orm.public.User
            .select("id", "name", "email", "createdAt")
            .orderBy((u) => u.createdAt.desc())
            .limit(limit)
            .offset(offset)
            .all(),
        db8.orm.public.User.aggregate((a) => ({ n: a.count() }))
    ]);

    const totalPages = Math.ceil(total.n / limit);

    return { users, total: total.n, totalPages };
}

export async function getUserById(id: number): Promise<User | null> {
    return await db8.orm.public.User
        .select("id", "name", "email", "createdAt")
        .first({ id });
}

export async function createUser(data: { name?: string; email: string; password?: string }): Promise<User> {
    return await db8.orm.public.User
        .select("id", "name", "email", "createdAt")
        .create({
            name: data.name,
            email: data.email,
            password: data.password,
        });
}

export interface JoinRequest {
    id: string;
    name: string;
    email: string;
    mobile?: string | null;
    message?: string | null;
    status: string;
    createdAt: Date;
}

export async function createJoinRequest(data: { name: string; email: string; mobile?: string; message?: string }) {
    return await db8.orm.public.JoinRequest.create(data);
}

export async function getPendingJoinRequests(): Promise<JoinRequest[]> {
    return await db8.orm.public.JoinRequest
        .where({ status: 'pending' })
        .orderBy((r) => r.createdAt.desc())
        .all();
}

export async function updateJoinRequestStatus(id: string, status: 'approved' | 'rejected') {
    return await db8.orm.public.JoinRequest
        .where({ id })
        .update({ status });
}

export interface PasswordResetRequest {
    id: string;
    email: string;
    reason?: string | null;
    status: string;
    createdAt: Date;
}

export async function hasPendingPasswordResetRequest(email: string): Promise<boolean> {
    const existing = await db8.orm.public.PasswordResetRequest
        .where({ email, status: 'pending' })
        .select("id")
        .first();
    return existing !== null;
}

export async function createPasswordResetRequest(data: { email: string; reason?: string }) {
    return await db8.orm.public.PasswordResetRequest.create(data);
}

export async function getPendingPasswordResetRequests(): Promise<PasswordResetRequest[]> {
    return await db8.orm.public.PasswordResetRequest
        .where({ status: 'pending' })
        .orderBy((r) => r.createdAt.desc())
        .all();
}

export async function getPasswordResetRequestById(id: string) {
    return await db8.orm.public.PasswordResetRequest.first({ id });
}

export async function updatePasswordResetRequestStatus(id: string, status: 'approved' | 'rejected') {
    return await db8.orm.public.PasswordResetRequest
        .where({ id })
        .update({ status });
}
