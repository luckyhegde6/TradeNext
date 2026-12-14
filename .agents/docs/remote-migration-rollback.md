# Remote scan-migration rollback runbook

**Status:** PREPARED, NOT EXECUTED (2026-12-14). The owner approved removing the unintended remote migration; the agent cannot target the remote database safely because `.env` values must not be read and a destructive schema change needs an explicit, verified target plus a backup.

## What is wrong

A migration subagent's first `prisma db migrate` resolved `.env` and applied `20261212T2246_add_market_scan` (two additive tables, indexes, one FK) to the remote `db.prisma.io` database. The deployed production client was built with contract `b2e1318…`, the remote database is now signed `4f4b7c0…`, and production logs show:

```
CONTRACT.SIGNATURE_MISMATCH  expected b2e1318…  actual 4f4b7c0…
```

No existing table or data was altered. `market_scan_slots` / `market_scan_items` are believed empty (no code in the deployed build writes them).

## Preconditions (all required)

1. The owner pastes the **remote direct (non-pooled) URL** into the run session, or runs the commands personally. Never read `.env` for it.
2. A current backup exists (Prisma console backup or `pg_dump` of the remote database) and its restore path is known.
3. Confirm the two tables are empty (read-only):
   ```sql
   select (select count(*) from market_scan_slots) as slots,
          (select count(*) from market_scan_items) as items;
   ```
   Any non-zero count means real data would be lost: STOP.
4. Run from a checkout of the **deployed** commit (contract `b2e1318…`), not from this branch.

## Steps

1. Verify the target explicitly (never rely on the shell environment):
   ```
   npx prisma migration status --db "<REMOTE_DIRECT_URL>"
   npx prisma db verify --db "<REMOTE_DIRECT_URL>"
   ```
   Expect the scan migration listed as applied and the signature mismatch warning.
2. Drop the tables (child first; indexes and FK go with them):
   ```
   psql "<REMOTE_DIRECT_URL>" -c "DROP TABLE IF EXISTS market_scan_items; DROP TABLE IF EXISTS market_scan_slots;"
   ```
3. Re-align the migration ledger. Check what Prisma reports:
   ```
   npx prisma migration status --db "<REMOTE_DIRECT_URL>"
   ```
   If it still lists `20261212T2246_add_market_scan` as applied, do **not** hand-edit the ledger table blindly; stop and inspect it in the Prisma console with support guidance. Leaving it may cause a future `db migrate` to treat it as already applied.
4. Re-sign the database with the deployed contract:
   ```
   npx prisma db sign --db "<REMOTE_DIRECT_URL>"
   ```
   If `db sign` is not supported against a remote target in this CLI version, STOP.
5. Verify:
   ```
   npx prisma db verify --db "<REMOTE_DIRECT_URL>"
   ```
   Then confirm production logs stop emitting `CONTRACT.SIGNATURE_MISMATCH`.

## Decision points

- **Alternative:** keep the tables and deploy a build containing the new contract (this branch). No destructive action, but the branch must be reviewed and deployed deliberately.
- Rollback of this rollback: the tables are recreatable by applying `20261212T2246_add_market_scan` again, but any rows written in between would be lost.

## What the agent will not do

Read `.env`, guess the remote URL, drop tables without a verified target and backup, or edit the migration ledger manually.
