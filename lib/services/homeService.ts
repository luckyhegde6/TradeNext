import { db8 } from "@/lib/prisma";

export async function getRecentPosts(limit: number = 3) {
    try {
        const posts = await db8.orm.public.Post
            .include("author", (a) => a.select("name"))
            .orderBy((p) => p.createdAt.desc())
            .limit(limit)
            .all();
        return posts;
    } catch {
        return [];
    }
}
