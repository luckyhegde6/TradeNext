import { db8 } from '../lib/prisma';
import { closeDb } from './close-db';
import { nseFetch } from '../lib/nse-client';

async function main() {
    console.log("Fetching NIFTY TOTAL MARKET symbols from NSE...");
    try {
        const response = await nseFetch('/api/equity-stockIndices?index=NIFTY%20TOTAL%20MARKET');

        if (!response || !response.data || !Array.isArray(response.data)) {
            console.error("Invalid response from NSE API:", response);
            return;
        }

        const symbols = response.data;
        console.log(`Found ${symbols.length} symbols. Upserting into database...`);

        let upsertedCount = 0;
        let errorCount = 0;

        for (const item of symbols) {
            // Skip the index itself if it's in the data
            if (item.symbol === 'NIFTY TOTAL MARKET') {
                continue;
            }

            try {
                const symbol = item.symbol;
                const companyName = item.meta?.companyName || item.symbol;
                const industry = item.meta?.industry || null;
                const series = item.meta?.activeSeries?.[0] || item.series || 'EQ';

                // symbol uniqueness is an index, not a constraint, so
                // upsert's conflictOn can't target it: find-then-write.
                const data = {
                    companyName: companyName,
                    industry: industry,
                    series: series,
                    isActive: true,
                };
                const existing = await db8.orm.public.Symbol.where({ symbol }).first();
                if (existing) {
                    await db8.orm.public.Symbol.where({ id: existing.id }).update(data);
                } else {
                    await db8.orm.public.Symbol.create({ symbol, ...data });
                }
                upsertedCount++;
            } catch (error) {
                console.error(`Failed to upsert symbol ${item.symbol}:`, error);
                errorCount++;
            }
        }

        console.log(`\nFinished processing symbols.`);
        console.log(`Successfully upserted: ${upsertedCount}`);
        if (errorCount > 0) {
            console.log(`Errors encountered: ${errorCount}`);
        }
    } catch (error) {
        console.error("Error fetching or processing symbols:", error);
    } finally {
        await closeDb();
    }
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    });
