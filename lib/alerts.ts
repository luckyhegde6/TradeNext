// lib/alerts.ts
import { db8 } from "@/lib/prisma";

export async function checkGainerAlerts(data: any[]) {
  for (const row of data) {
    if (row.pChange > 5) {
      await db8.orm.public.Alert.create({
        type: "price_jump",
        symbol: row.symbol,
        condition: { pChange: row.pChange },
      });
    }
  }
}
