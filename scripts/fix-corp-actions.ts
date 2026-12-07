// scripts/fix-corp-actions.ts
// Fix corporate actions with incorrect actionType

import { db8 } from "../lib/prisma";
import { closeDb } from "./close-db";

function parsePurpose(purpose: string): { actionType: string; dividendAmount?: number } {
  const p = (purpose || "").toLowerCase();
  let actionType = "OTHER";
  let dividendAmount: number | undefined = undefined;

  if (p.includes("dividend")) {
    actionType = "DIVIDEND";
    const match = purpose.match(/Rs\.?\s*([\d,.]+)/i);
    if (match) {
      dividendAmount = parseFloat(match[1].replace(/,/g, ""));
    }
  } else if (p.includes("bonus")) {
    actionType = "BONUS";
  } else if (p.includes("split") || p.includes("sub-division")) {
    actionType = "SPLIT";
  } else if (p.includes("rights")) {
    actionType = "RIGHTS";
  } else if (p.includes("buyback")) {
    actionType = "BUYBACK";
  } else if (p.includes("interest")) {
    actionType = "INTEREST";
  } else if (p.includes("demerger")) {
    actionType = "DEMERGER";
  }

  return { actionType, dividendAmount };
}

async function fixCorporateActions() {
  console.log("Starting corporate actions fix...");

  // Find all records with actionType = "OTHER"
  const otherRecords = await db8.orm.public.CorporateAction
    .where({ actionType: "OTHER" })
    .select("id", "symbol", "subject", "exDate")
    .all();

  console.log(`Found ${otherRecords.length} records with actionType = "OTHER"`);

  let updated = 0;
  let deleted = 0;

  for (const record of otherRecords) {
    const { actionType, dividendAmount } = parsePurpose(record.subject || "");

    if (actionType === "OTHER") {
      // Delete records that couldn't be categorized (board meetings, AGMs, etc.)
      await db8.orm.public.CorporateAction.where({ id: record.id }).delete();
      deleted++;
      console.log(`DELETED: ${record.symbol} - ${record.subject}`);
    } else {
      // Check if a record with correct actionType already exists
      const existing = await db8.orm.public.CorporateAction
        .where({ symbol: record.symbol, actionType })
        .where((c) => (record.exDate ? c.exDate.eq(record.exDate) : c.exDate.isNull()))
        .first();

      if (existing) {
        // Merge data from old record to existing record, then delete old
        const mergedDividend =
          dividendAmount ||
          (existing.dividendPerShare != null ? Number(existing.dividendPerShare) : null);
        await db8.orm.public.CorporateAction.where({ id: existing.id }).update({
          subject: record.subject,
          dividendPerShare: mergedDividend != null ? String(mergedDividend) : null,
        });
        await db8.orm.public.CorporateAction.where({ id: record.id }).delete();
        console.log(`MERGED: ${record.symbol} (${record.subject}) -> ${actionType}`);
      } else {
        // Update the record with correct actionType
        await db8.orm.public.CorporateAction.where({ id: record.id }).update({
          actionType: actionType,
          dividendPerShare: dividendAmount != null ? String(dividendAmount) : undefined,
        });
        console.log(`UPDATED: ${record.symbol} -> ${actionType} (${record.subject})`);
      }
      updated++;
    }
  }

  console.log(`\nFix complete!`);
  console.log(`  Updated: ${updated} records`);
  console.log(`  Deleted: ${deleted} records`);

  // Show final counts
  const counts = await db8.orm.public.CorporateAction
    .groupBy("actionType")
    .aggregate((a) => ({ n: a.count() }));

  console.log("\nFinal counts:");
  for (const c of counts) {
    console.log(`  ${c.actionType}: ${c.n}`);
  }
}

fixCorporateActions()
  .catch(console.error)
  .finally(async () => {
    await closeDb();
  });
