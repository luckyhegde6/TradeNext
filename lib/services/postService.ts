import { db8 } from "@/lib/prisma";

export async function getPaginatedPosts(page: number, postsPerPage: number) {
    const offset = (page - 1) * postsPerPage;

    const posts = await db8.orm.public.Post
        .include("author", (a) => a.select("name"))
        .orderBy((p) => p.createdAt.desc())
        .limit(postsPerPage)
        .offset(offset)
        .all();

    return posts;
}

export async function getTotalPosts() {
    return (await db8.orm.public.Post.aggregate((a) => ({ n: a.count() }))).n;
}

export async function createPost(data: { title: string; content: string; authorEmail: string }) {
    const author = await db8.orm.public.User.where({ email: data.authorEmail }).first();
    if (!author) throw new Error(`Author not found: ${data.authorEmail}`);
    return await db8.orm.public.Post.create({
        title: data.title,
        content: data.content,
        author: (a) => a.connect({ id: author.id }),
    });
}