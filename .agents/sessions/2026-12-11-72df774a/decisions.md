# Session decisions — 2026-12-11-72df774a

## Incident
- Post-merge of PR #183 (`72df774`), Netlify production + preview logs show mass `53300` DB errors 02:57–03:05 UTC-ish (local prefix), still live in admin check at 03:04–03:05.

## Exact errors (verbatim keys)
- `remaining connection slots are reserved for roles with the SUPERUSER attribute` — server `max_connections` exhausted.
- `too many connections for role "prisma_migration"` (SQLSTATE `53300`, `InitPostgres`, `postinit.c:976`) — role `CONNECTION LIMIT` exhausted; new backend refused at connection setup, not a slow query.
- `SqlConnectionError: Connection terminated due to connection timeout` from `pg-pool` `#checkOut` — pool slot wait timed out.
- `CONTRACT.SIGNATURE_READ_FAILED` — Prisma 8 contract verification cannot read DB.
- `SQLite: failed to sync <table>` ×~20; partial mirror `totalRows=2343` vs full `3117`.
- Separate: Prisma Cloud check `HostedStateBootstrapError` (no deploy state but existing `Tradenext` DB) — not Netlify; Netlify `Deploy` workflow passed.

## Code trace / root cause
- `lib/prisma.ts:122-134` — `guardPool(new Pool({ connectionString: databaseUrl, max: 5, min: 1, ... }))` created per lambda instance.
- `lib/db/server.ts:6-13` — second `pg.Pool({ max: 5, min: 0 })` imported by `companyService` / `ingestService`.
- `instrumentation.ts:21-160` — on EVERY instance: three leader watchdogs, intelligence cache restore, SQLite init/sync, ops persistence, write-behind flush, price flush timer — all DB-touching at boot.
- `leader.ts:38-49` — three watchdog claim/standby loops.
- **CORRECTION (user, 2026-12-11):** runtime `DATABASE_URL` is ALREADY pooled; `DIRECT_URL` is proper. Grep confirms `DIRECT_URL` is used only in `prisma.config.ts` (DDL) and one-off scripts (`cleanup-remote-db.ts`, `backfill-corporate-actions-prod.ts`), never in runtime `lib/` or `app/`. The earlier direct-URL hypothesis is retracted.
- ~30 instances × up to 10 pool slots + boot queries > pooled endpoint's backend capacity / role limit and server `max_connections`.

## Hypothesis (corrected)
Connection exhaustion is caused by per-instance pg pools (max 5 × 2 modules, `min: 1` in `lib/prisma.ts`) opening through a pooled endpoint that still has a finite backend connection pool. The pooled URL authenticates as `prisma_migration`, hence the role-named 53300s. Cap per-instance pools on Netlify; no env change needed.

## Decisions / scope
- User chose: implement serverless pool cap; user will handle Netlify runtime env change (guided separately).
- Branch: `fix/serverless-db-pool-cap` from `main`.
- Reuse `lib/netlify.ts isNetlifyRuntime()` — no new detection logic.
- Serverless pool: `max: 2` (override via `PRISMA_DB_POOL_MAX`), `min: 0`; keep local/dev `max: 5`, `min: 1`; keep idle/connection/statement/query timeouts unchanged.
- No `.env*`, schema, package, prod, DB writes, commit, push, PR, merge, or deploy. No nested subagents.
- Out of scope: gating boot DB work, Prisma Cloud state fix, env value changes.
