import 'dotenv/config';
import { definePrismaConfig } from 'prisma/config';
import { defineConfig as ormConfig, postgres16, postgresDriver } from '@prisma/orm-postgres/config';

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
        contract: { path: 'prisma/contract.prisma', requiredCapabilities: [...postgres16, ...postgresDriver] },
        db: { connection: getMigrationUrl() },
        migrations: { dir: 'prisma/migrations' },
        output: 'prisma/generated',
    }),
    // Prisma Cloud single-app mode reads build/start from this section, not the
    // GitHub action's build-command input. Keep migrations out of CI builds.
    service: { build: 'npx prisma contract emit && npm run quickbuild' },
});
