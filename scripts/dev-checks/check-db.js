import { db8 } from "../../lib/prisma";
import { closeDb } from "../close-db";
import logger from "../../lib/logger";

async function checkUsers() {
  try {
    const count = await db8.orm.public.User.aggregate((a) => ({ n: a.count() }));
    console.log("Total users in database:", count.n);

    const users = await db8.orm.public.User.select("id", "email", "role").all();
    console.log("Users:", users);
   } catch (error) {
     console.error("Error connecting to database:", error.message);
     logger.error({ msg: "Database check failed", error: error.message });
   } finally {
    await closeDb();
  }
}

checkUsers();
