const useRemoteDb = process.env.USE_REMOTE_DB === 'true';

if (useRemoteDb) {
  const remoteUrl = process.env.DATABASE_REMOTE || process.env.ACCELERATE_URL;
  if (remoteUrl) {
    process.env.DATABASE_URL = remoteUrl;
  }
} else if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/tradenext';
}

// Dynamic import so the URL selection above runs before lib/prisma resolves it.
const { db8 } = await import("../lib/prisma");
const { closeDb } = await import("./close-db");

async function main() {
  const users = await db8.orm.public.User
    .select("email", "name", "role", "isVerified", "isBlocked")
    .all();

  console.log(JSON.stringify(users, null, 2));
}

main()
  .catch(console.error)
  .finally(async () => {
    await closeDb();
  });

export {};
