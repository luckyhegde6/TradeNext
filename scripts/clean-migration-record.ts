import 'dotenv/config';
import { closeDb } from './close-db';
import { dynamicRawQuery } from '../lib/db-raw';

const MIGRATION_NAME = '20260311143000_add_corporate_action_unique';

async function cleanFailedMigration() {
  try {
    const result = await dynamicRawQuery(
      'DELETE FROM _prisma_migrations WHERE migration_name = $1',
      [MIGRATION_NAME],
    );
    console.log('Deleted migration record:', result);

    // Verify it's gone
    const remaining = await dynamicRawQuery(
      'SELECT COUNT(*) as count FROM _prisma_migrations WHERE migration_name = $1',
      [MIGRATION_NAME],
    );
    console.log('Remaining records:', remaining);
  } catch (e) {
    console.error('Error:', e);
  } finally {
    await closeDb();
  }
}

cleanFailedMigration();
