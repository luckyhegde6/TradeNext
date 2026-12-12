// lib/db/server.ts
import pg from 'pg';
import dotenv from 'dotenv';
import { resolveDbPoolLimits } from '../db-guard';
import { isNetlifyRuntime } from '../netlify';
dotenv.config();

// Cap per-instance pool size on Netlify so lambda fleets cannot exhaust the
// role's connection limit (53300). PRISMA_DB_POOL_MAX overrides when set.
const { max } = resolveDbPoolLimits(process.env, isNetlifyRuntime());

export const poolQuery = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max, // Conservative pool — avoid exhausting the DB connection limit
    min: 0,
    idleTimeoutMillis: 15000, // Close idle connections after 15s
    connectionTimeoutMillis: 5000, // Connection timeout
    query_timeout: 30000, // 30 second query timeout
});
