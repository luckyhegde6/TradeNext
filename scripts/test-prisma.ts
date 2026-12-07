import { db8 } from "../lib/prisma";
import { closeDb } from "./close-db";

async function main() {
  console.log("Checking the shared Prisma 8 runtime...");
  try {
    const users = await db8.orm.public.User.aggregate((a) => ({ n: a.count() }));
    console.log("Connected to database successfully", users);
  } catch (e) {
    console.error("Error:", e);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

main();
