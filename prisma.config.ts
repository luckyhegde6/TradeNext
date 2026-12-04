import 'dotenv/config';
import { definePrismaConfig } from 'prisma/config';
import { defineConfig as ormConfig, prisma7Schema } from '@prisma/orm-postgres/config';

const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/tradenext';

function getDatabaseUrl(): string {
    if (process.env.USE_REMOTE_DB === 'true') {
        return process.env.DATABASE_REMOTE || process.env.ACCELERATE_URL || LOCAL_DATABASE_URL;
    }
    return process.env.DATABASE_URL || LOCAL_DATABASE_URL;
}

// Prisma migration/DDL commands must not use pooled query or Accelerate URLs.
function getMigrationUrl(): string {
    return process.env.DIRECT_URL || getDatabaseUrl();
}

export default definePrismaConfig({
    orm: ormConfig({
        contract: prisma7Schema('prisma/schema.prisma'),
        db: { connection: getMigrationUrl() },
        migrations: { dir: 'prisma/migrations' },
        output: 'prisma/generated',
    }),
});
