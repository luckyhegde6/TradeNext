import { db8 } from "../../lib/prisma";
import { closeDb } from "../close-db";

async function checkData() {
  try {
    const blockCount = (await db8.orm.public.BlockDeal.aggregate((a) => ({ n: a.count() }))).n;
    const bulkCount = (await db8.orm.public.BulkDeal.aggregate((a) => ({ n: a.count() }))).n;
    const shortCount = (await db8.orm.public.ShortSelling.aggregate((a) => ({ n: a.count() }))).n;

    console.log("Database counts:");
    console.log("  Block Deals:", blockCount);
    console.log("  Bulk Deals:", bulkCount);
    console.log("  Short Selling:", shortCount);

    // Show sample block deal
    if (blockCount > 0) {
      const sample = await db8.orm.public.BlockDeal.first();
      console.log("\nSample Block Deal:", JSON.stringify(sample, null, 2));
    }
  } catch (error) {
    console.error("Error:", error.message);
  } finally {
    await closeDb();
  }
}

checkData();
