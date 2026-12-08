import { closeDb } from './close-db';
import { dynamicRawQuery } from '../lib/db-raw';

async function main() {
  try {
    // Check if tokenVersion column exists
    const result = await dynamicRawQuery<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type
       FROM information_schema.columns
       WHERE table_name = 'User' AND column_name = 'tokenVersion'`,
    );

    console.log('tokenVersion column:', result);

    if (result.length === 0) {
      console.log('Adding tokenVersion column...');
      await dynamicRawQuery(
        `ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 1`,
      );
      console.log('Column added successfully!');
    } else {
      console.log('Column already exists');
    }
  } catch (error) {
    console.error('Error:', error instanceof Error ? error.message : error);
  } finally {
    await closeDb();
  }
}

main();
