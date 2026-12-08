import { db8 } from "../lib/prisma";
import { closeDb } from "./close-db";

async function main() {
  const count = await db8.orm.public.Symbol.aggregate((a) => ({ n: a.count() }));
  console.log(`Total symbols in database: ${count.n}`);

  const sample = await db8.orm.public.Symbol.limit(5).all();
  console.log('Sample symbols:', JSON.stringify(sample, null, 2));
}

main()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await closeDb();
  });
