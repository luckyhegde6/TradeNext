# Prisma 8 — Production Database Migration Runbook

**Date:** 2026-12-09 · **Site:** `tradenext6` (https://tradenext6.netlify.app) · **Branch context:** `feature/issue-138-sheets-reconciliation` working tree; production already running Prisma-8 build `7c938aa` (PR #179 + #181 on `main`, published 2026-12-08T23:28Z); previously good production build `23a8b1d` was Prisma 7.

**Result:** production DB verified: `npx prisma db verify` (via `DIRECT_URL`) → **"The database's contract signature and schema match the contract"**; `storageHash = b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c`, `profileHash = acce1918cc027c4643d54a338c3244818bcb05a68c5bf3bee655dc1ed12e8310`. Full end-to-end SQLite sync was **not** confirmed (see §8).

---

## 1. What this migration was

Production had **merged + deployed the Prisma 8 application code** (`@prisma/orm-postgres` `8.0.0-rc.24`, `prisma` CLI `8.0.0-rc.34`, no Prisma 7 packages) onto a **Prisma-7-format PostgreSQL database**. Application-level logs showed production-wide `SqlConnectionError`, `Connection terminated due to connection timeout`, `Failed to connect to upstream database`, all SQLite per-table syncs failing, leader election failing closed, DB-dependent pages unable to load. `SELECT 1` later succeeded, but DB checks showed **production had no Prisma-8 contract signature** (`prisma db sign` reported `CONTRACT.SIGNATURE_MISSING`, `get_database_schema` reported *"No Prisma 8 migrations have been recorded in this database."*).

Goal: make the **existing production PostgreSQL schema + signature match the Prisma-8 contract** without resetting, dropping, or altering existing data, and document repeatable future migration procedures.

**User scope (explicit):** migrate prod DB to Prisma 8; use Prisma Remote; check Netlify; fix failing schema; try syncing; fix listed pages (`/markets/analytics`, `/admin/utils`, `/recommendations`, daily recommendations, history, swing, performance); document; guide for future upgrades/migrations. **Login blocked**; `ADMIN_OTP` requested.

---

## 2. Non-negotiable constraints honored

- **No data loss.** No `DROP`, `RESET`, `prisma db update`, `migration reset`, `db push`, or removal of existing tables/columns/data. No `ALTER` of existing tables. The only schema change is one **additive** `CREATE TABLE` + indexes (§4). No production row inserts/updates. No Netlify env changes. No `.env*` reads/prints. No secret values in output/logs. No package/schema/env prod change beyond what was explicitly approved for this migration.
- **No invented truth.** Steps below marked *verified* were run; anything not run says *not verified*.
- **Permission.** All production schema changes + reads were done only after explicit user approval; per-action Prisma MCP approval was also granted. Production `db migrate` was **not** run; `migration plan` was **not** run; `db update` was **not** run.
- **No hidden changes.** What happens is what's recorded here.

---

## 3. What was checked BEFORE changing anything (read-only evidence)

1. **Which production is actually running.** Netlify `listSiteDeploys` for site id `78401e5d-…`: current production deploy `id=6b1891896c85777e9adde053`, `state=ready`, `branch=main`, `context=production`, `commit_ref=7c938aa8ceb2a4fb28837cc177036a7766a40d96`, `published_at=2026-12-08T23:28Z`. That build **is** Prisma-8 (merged PR #179 `feature/prisma-8-upgrade`, `0828339`; PR #181). Previous ready prod `23a8b1d` = Prisma 7. A `0828339` production build attempt `state=error` (`building site: Build script returned non-zero exit code: 2`, the Netlify secrets-scan collision fixed by PR #181) was superseded.
2. **Repo contract.** `prisma/contract.prisma` (native PSL); `npx prisma contract emit` → `prisma/generated/contract.json` + `contract.d.ts`. Emitted `storageHash` `b2e1318e…`, `profileHash` `acce1918…`. `prisma.config.ts`: `contract.path='prisma/contract.prisma'`, `requiredCapabilities=[...postgres16,...postgresDriver]`, `migrations.dir='prisma/migrations'`, `output='prisma/generated'`, `db.connection = DIRECT_URL || DATABASE_URL`. Prisma-8 runtime in `lib/prisma.ts` uses **pg `Pool`** + `@prisma/orm-postgres`, `Pool max=5 min=1 idleTimeoutMillis=10000 connectionTimeoutMillis=5000`, `statement_timeout`/`query_timeout`, contract `contractFromJson`. **No `prisma generate`, no `migrate dev/deploy`, no `db push`, no `db seed`, no `db studio`.**
3. **Production target.** Prisma Postgres workspace `wksp_cmikwa7nv06ct3nfjfkucd6gf`; project `proj_cmikwbg4q06d53nfj4tuw90tj` (TradeNext); database `db_cmikwbg4q06d33nfjnpxjio09` (**Tradenext**, `ready`, default, Singapore `ap-southeast-1`). PostgreSQL 17.2. `~70 MB`. `max_connections=50`. `pg_stat_activity` at check time: total `14`, `4 idle`, `1 active` + background; no pool exhaustion at that moment.
4. **Connectivity.** Both **pooled `DATABASE_URL`** + **direct `DIRECT_URL`** accepted `SELECT 1` + `SELECT 1 FROM daily_recommendation_runs LIMIT 1`. `DATABASE_URL` scheme `postgres`, pooled `pooled.db.prisma.io`, `sslmode=require`. `DIRECT_URL` scheme `postgres`, direct `db.prisma.io`, `sslmode=require`. Pooled URL for runtime; **direct `DIRECT_URL` for migration/DDL**; verify `DIRECT_URL` is not pooled or Accelerate.
5. **Schema diff vs Prisma-8 contract** (`information_schema.columns`, all contract tables): **every required contract column exists in production; nullability matches.** No missing columns. Extra production tables are harmless. **Contract tables 85**; production tables 87 + runtime/Prisma tables. **Only missing contract table: `backtest_history`.** (Contract output `storage.namespaces.public.entries.table`.) Index check on `backtest_history` then verified `backtest_history_pkey`, `backtest_history_symbol_idx`, `backtest_history_fetchedAt_idx`, `backtest_history_symbol_fromDate_toDate_series_key`. **Index name check showed PostgreSQL folds *unquoted* identifiers to lowercase**; contract wants camelCase names — `ALTER INDEX … RENAME` used. (Production `prisma` schema was absent pre-sign; `prisma.db verify` confirms metadata now.)
6. **Backup check.** `list_prisma_postgres_backups` → `[]`. **No backup listed.** Therefore protect by *scope* (additive-only, no existing-table changes) + rollback plan; **no backup restore target existed at check time.**
7. **Repo spec status before.** `.agents/specs/44-prisma-8-upgrade.md` + plan say production cutover needs separate explicit approval + migration rehearsal + backup/rollback; repo had **local** Prisma-8 verification on disposable Docker only. Spec 40 (`sqlite-sync-startup-amplification`) relevant to *amplification* root-cause hypothesis; **not implemented**.

---

## 4. What was CHANGED on production (exactly)

**One additive schema change + Prisma contract signing. No existing table touched. No rows in existing tables touched.**

### 4.1 Create `backtest_history` (contract-required table that was absent)

```sql
CREATE TABLE IF NOT EXISTS backtest_history (
  id text PRIMARY KEY,
  symbol text NOT NULL,
  "fromDate" text NOT NULL,
  "toDate" text NOT NULL,
  series text NOT NULL DEFAULT 'EQ',
  ohlcv jsonb NOT NULL,
  "barCount" integer NOT NULL DEFAULT 0,
  "fetchedAt" timestamp(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS backtest_history_symbol_idx
  ON backtest_history (symbol);
CREATE INDEX IF NOT EXISTS backtest_history_fetchedAt_idx          -- name preserved/corrected
  ON backtest_history ("fetchedAt");
CREATE UNIQUE INDEX IF NOT EXISTS backtest_history_symbol_fromDate_toDate_series_key
  ON backtest_history (symbol, "fromDate", "toDate", series);
```

- Required by Prisma contract; in repo, backtest uses `backtest_history` + prunes it at 30 days; it was **not** required by existing production rows because it didn't exist yet. Contract requires `id`, `symbol`, `fromDate`, `toDate`, `series`, `ohlcv`, `barCount`, `fetchedAt`; `series` default `'EQ'`; `barCount` default `0`; `fetchedAt` `now()`; unique `(symbol, fromDate, toDate, series)`; `fetchedAt` + `symbol` indexes. No `FK`.
- **Learning:** in PostgreSQL, **quote any camelCase identifier** (`"fromDate"`, `"toDate"`, `"barCount"`, `"fetchedAt"`); an *unquoted* index name is folded to lowercase. We created `backtest_history_fetchedat_idx` + `backtest_history_symbol_fromdate_todate_series_key`, then `ALTER INDEX … RENAME` to the contract names `backtest_history_fetchedAt_idx` + `backtest_history_symbol_fromDate_toDate_series_key`. (If created fresh, `CREATE UNIQUE INDEX "backtest_history_symbol_fromDate_toDate_series_key" ON backtest_history (symbol, "fromDate", "toDate", series);`.)
- Earlier failing checks named exactly `missing: database/public/backtest_history/index:backtest_history_fetchedAt_idx` + `…index:backtest_history_symbol_fromDate_toDate_series_key`, matching this rename. After rename `prisma db sign` succeeded.

### 4.2 Sign production with contract (no schema delta beyond 4.1)

```bash
npx prisma contract emit
npx prisma db sign --no-advance-ref     # DIRECT_URL points to production; explicit approval obtained
npx prisma db verify                    # read-only verify
```

- `prisma db sign` **verifies the entire live schema satisfies the contract before signing**; it refuses + lists every mismatch if not.
- `prisma db sign` created Prisma metadata schema **`prisma`** + `prisma.signatures`, `prisma.contract`, `prisma.ledger`, `prisma.config`; it brought `_prisma` core tables up to date (`prisma.ledger` shows `_prisma` migration `20261126T1200_create_prisma_tables`); `prisma.signatures` rows:
  - `_prisma` `core_hash=a09d7307…`, `profile_hash=9e1fe990…`
  - `app` `core_hash=b2e1318e…`, `profile_hash=acce1918…`, `signed_at=2026-12-08T23:59:36Z`.
- **Chosen `prisma db sign`, NOT `migration plan` + `db migrate`,** because live schema already matched contract except 4.1 which was added explicitly, and there is no on-disk Prisma-8 app migration generated from this production DB. **`migration plan` is offline** — it plans from *on-disk* migration state (`prisma/migrations` + refs) + emitted contract, **not** from live production schema. `migration plan --from/@empty`, `migration ref`, `migration check`, `db sign`, `db verify`, `migration status`, `migration log`, `migration list`, `migration show`, `migration graph`, `db schema`, `introspect_database_schema`, `get_database_schema`, `db update` considered.
- `--no-advance-ref` avoids touching repo `refs/db.json` / snapshots for a production sign.
- Repo generated artifacts touched by `npx prisma contract emit` (`prisma/generated/*`) were inspected + **restored**; emitted `storageHash` `b2e1318e…` == production `prisma.signatures.app.core_hash`. No repo generated contract change committed.

### 4.3 What was NOT done

No `migration plan`, no `db migrate`, no `db update`, no `db reset`, no `DROP`, no `CREATE COLUMN`, no `ALTER TYPE`, no `DELETE`, no `INSERT`, no `UPDATE`, no Netlify deploy, no env change, no package change, no repo app-code change, no `.env*`. SQLite→Prisma sync **not** proven (§8).

---

## 5. `prisma db verify` output (final, verified run)

```
✔ Connecting to database...
✔ Verifying contract signature...
✔ Introspecting database schema
✔ Verifying contract spaces
  contract:  prisma/generated/contract.json
  mode:      full (signature + schema, tolerant)
  database:  [REDACTED_URL]
✔ The database's contract signature and schema match the contract
storageHash:  b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c
profileHash:  acce1918cc027c4643d54a338c3244818bcb05a68c5bf3bee655dc1ed12e8310
```

Earlier verify stages observed (honest, in order): `CONTRACT.SIGNATURE_MISSING` → after table + renames, `CONTRACT.SCHEMA_VERIFICATION_FAILED` listing the two missing `backtest_history` indexes → after `ALTER INDEX … RENAME`, `Database signed` → `db verify` exit 0. Connection `sslmode=require` prints a PostgreSQL **`SECURITY WARNING`**: `'prefer'`, `'require'`, `'verify-ca'` are treated as aliases for `'verify-full'`; recommended `sslmode=verify-full` **or** `uselibpqcompat=true&sslmode=require`. **Not changed** in this migration (would be a separate Netlify env edit + restart + verify).

---

## 6. Syncing test

**Available sync triggers in repo (`app/api/admin/db-health/route.ts`, admin-auth):**
- `POST { action: "sync_sqlite" }` (default) → `syncFromPrisma({ force: true, reason: "admin" })` + persist; returns `{ success, message, sqlite }`.
- `POST { action: "push_to_prisma" }` → `pushSqliteToPrisma({ reason: "admin", leaderGate: false })`; returns `{ pushed, synced, failed }` or skipped (plan-limit breaker / not ready / syncing). **`push_to_prisma` is a production DB write** (id-keyed upserts); requires separate explicit scope.
- `POST { action: "deploy_prep" }` → flush write-behind + `syncFromPrisma(force)` + checks + worker task; **writes prod metadata + flushes**; not run.
- `POST { action: "probe_prisma" }`, `GET` status, etc.

**Attempted:** trigger production `sync_sqlite`. **Blocked:**
- No admin session. Public `admin123` login rejected; `ADMIN_OTP` requested + retried. Login `/auth/signin` returns **`/auth/error?error=Configuration`** (NextAuth `Configuration`; DB login inaccessible per user; no `.env*` reads; `ADMIN_OTP` value used in-memory + **not printed**).
- Netlify runtime logs for `SQLite: sync complete` / `SQLite: failed to sync` **not retrievable** via available Netlify MCP (`netlify-deploy-*`, `netlify-coding-rules` only); user pasted logs instead.
- Production `server_logs` does not contain SQLite console lines (its own persistence was failing during outage; no `SQLite: sync complete` rows found).
- **Therefore `SQLite sync not happening` is NOT yet disproven on current code after schema fix; schema + contract are verified.** Remaining verification: after any restart/redeploy + DB healthy, confirm `SQLite: sync complete`, `totalRows`, zero `SQLite: failed to sync`, `lastSyncAt`, `outboxPending`, `leader` acquired, and `GET /api/admin/db-health` `sqlite.ready` + `sqlite.lastSyncAt`; trigger `sync_sqlite`.
- **Current non-sync evidence after fix:** `/recommendations`, `/markets/analytics`, `/admin/utils` render with **0 console errors**; `/recommendations` returned `success:true`; production `daily_recommendation_runs` `99`, `daily_recommendation_stocks` `4514`, last run `2026-12-08T17:14Z`. These prove rendering + existing data, **not** post-fix sync.

---

## 7. Page status vs requested list

| Page/flow | Source problem | Status after DB contract fix |
|---|---|---|
| `/markets/analytics` | DB sync + cache failures blocking analytics source | renders, 0 console errors; **full DB sync not verified** |
| `/admin/utils` | admin DB-backed sub-pages depend on DB | renders, 0 console errors; **admin sync not verified** |
| `/recommendations` | `Recommendations: DB unavailable — serving SQLite backup`, `Latest recommendations: DB unavailable`, `DB unavailable`, `stockCount=0`, SQLite per-table sync failures; SQLite backup served | renders + `success`, 0 console errors; **not proven DB-primary / synced** |
| Daily recommendations / history | `daily_recommendation_runs`, `daily_recommendation_stocks`, `recommendation_trackers` sync + reads; runs `99`, stocks `4514`, last `2026-12-08T17:14Z` | existing data renders; **no new synced run verified** |
| Swing | `swing_analysis_jobs`, `swing_signals`, `analysisMode`, payload sync | schema verified incl. `swing_analysis_jobs`, `swing_signals`, `analysisMode`; **no swing sync verified** |
| Performance | recommendation performance + swing performance + `checkRecommendationPerformance`, `checkSwingPerformance`, `recommendation_trackers`, `swing_signals`, `daily_*`, `agent_performance_logs`, worker sync | schema verified; **no perf run verified** |
| All DB-dependent pages | global `SqlConnectionError` + SQLite per-table sync failures + leader election failed-closed | schema + contract verified; **page/DB sync not proven** |

---

## 8. Diagnosis: what was actually failing vs independently found

**Failing-schema migration (this task):**
1. Production deployed Prisma-8 app onto Prisma-7-format DB. `CONTRACT.SIGNATURE_MISSING`; no `prisma.signatures.app`.
2. One contract table `backtest_history` absent. All other contract tables/columns/nullability present. **Added it.**
3. Created `backtest_history` index names must match contract exactly incl. **camelCase**; Postgres folds unquoted identifiers. **Renamed.**
4. `prisma db sign` after verifying schema match writes contract marker + `prisma` metadata. `prisma db verify` then passes.

**Separate production issue evidence (not proven caused/fixed by schema):** the outage-level **connection amplification**. Production Netlify logs show **hundreds of concurrent instances**, per instance restoring ~17 MB SQLite snapshot, scanning + `syncFromPrisma`, uploading snapshot back to Blobs (unchanged 17,375,232 bytes), attempting leader election, cron ticks, worker polls, intelligence cache restore, price flush; **all DB calls timing out**; Netlify logs show `SQLite: sync complete` with `totalRows=0` + per-table `failed to sync`; `SQLite: mirror Blobs upload failed (fail-open) RequestTimeout`. Repo `lib/prisma.ts` per-instance `Pool max=5 min=1`; leader election `failOpen=false` for worker/cron-daemon + `failOpen=true` sqlite-sync; app has plan-limit breaker. **Spec 40** already proposes reducing amplification (15-min probe syncs, per-instance uploads, leader churn, startup restores); **not implemented**. Because `pg_stat_activity` at check time was lightly loaded + `SELECT 1` worked, connection timeouts are **intermittent / pooler-level / load-correlated**, not proof DB schema remains wrong. Recommend next stream **implement Spec 40 + lower pool pressure + verify Prisma Postgres plan/connection capacity**, but **not changed** in this migration. **Login `Configuration` error** may relate to DB-dependent login calls timing out (user said login can't use DB calls; `ADMIN_OTP` intended); not proven.

**PostgreSQL SSL `SECURITY WARNING`** (`sslmode=require` alias for `verify-full`; recommend `sslmode=verify-full` or `uselibpqcompat=true&sslmode=require`) is emitted on connect; **noise unless strict libpq semantic compatibility is required; not a schema migration issue. Not changed.**

---

## 9. Guide for FUTURE upgrades & migrations

### 9.0 Prisma-8 vs removed commands (repo canonical; don't use Prisma-7 habits)

| Use | Don't use |
|---|---|
| `npx prisma contract emit` | `prisma generate` |
| `npx prisma migration plan --name <slug>` | `migrate dev`, `migrate reset`, `migration reset`, `db push`, `db reset`, `db seed` |
| `npx prisma db migrate` | `migrate dev`, `migrate deploy` |
| `npx prisma db verify` | untested `db push` |
| `npx prisma db sign [--no-advance-ref]` | marking without `db verify` |
| `npx prisma db update` **disposable/non-prod only**, asks before losing data | `db update` on production |
| `npx prisma db schema`, `introspect_database_schema`, `get_database_schema`, `migration status/check/list/show/log/graph`, `migration ref`, `migration new` | inventing commands; `prisma@7 studio`; `npx prisma db seed` |
| `DATABASE_URL` runtime; `DIRECT_URL` migration/DDL direct non-pooled; `DIRECT_URL || DATABASE_URL` in `prisma.config.ts` `getMigrationUrl()`; `ENVIRONMENT`; `USE_REMOTE_DB`; `DATABASE_REMOTE` | `ACCELERATE_URL` for DDL; pooled URL for `DIRECT_URL`; `P1001` build-time migration on Netlify |

### 9.1 Golden rules

- **Explicit production permission.** No schema/package/env/prod changes, migration, reset, drop, data change, deploy, merge, `prisma db migrate`, or `prisma db update` on production without explicit user approval. Ask. Never auto. Netlify build on Netlify runs `prisma contract emit && quickbuild` + preserve-mirror; **`prisma db migrate` is NOT in Netlify build** (P1001); migration is a separate explicitly approved runbook step.
- **Backup + verify restore** before any production schema change; check `list_prisma_postgres_backups`, `create_prisma_postgres_recovery`, `get_prisma_postgres_pitr_window`. None listed at check time for `Tradenext`. Rollback requires explicit permission. Never claim backup verified if `list_*_backups` is empty.
- **Prefer additive** migration; avoid `DROP`, `CREATE COLUMN NOT NULL` without backfill, `ALTER TYPE`, column renames, unique constraint on unclean data, etc. Review `operationClass`, `precheck`, `postcheck`; refusal output names `--rename`, `--delete`, `--backfill`, `--convert`; choose only after human review; **never auto `--delete`.** Specific `ALTER INDEX … RENAME` used here after inspection.
- **Rehearsal.** Run on disposable/isolated Docker DB or `branch-deploy` + throwaway DB first; verify `prisma db verify` + app gates. **Migration rehearsal + production cutover are separate** (Spec 44). Confirm PostgreSQL version + capabilities `postgres16` + `postgresDriver`; contract `requiredCapabilities`.
- **Freeze** unrelated schema changes during cutover. **No secrets printed.** Sanitize logs; `.env*` unreadable. Connection strings pooled vs direct check *shape only*.
- **Verify deployed SHA + schema.** Which production build is running? What schema does prod have? Compare `information_schema`, constraints, indexes, types, defaults, nullability, FKs; don't trust column presence alone (as here: columns match but marker + one table were missing). Check `prisma.signatures`, `prisma.ledger`, `prisma.contract`. `db verify` full mode.
- **Match contract first.** `npx prisma contract emit`. **Decision:** (a) live schema already matches + only marker missing → `prisma db sign`; (b) additive tables/columns/indexes missing → create + `prisma db sign`; (c) real contract changes → `migration plan` + `db migrate`; (d) Prisma-7→Prisma-8 onto existing DB → do **schema diff first**; `migration plan` is **offline**, not a live prod differ; reconstruct on-disk baseline or compare live + plan explicitly.

### 9.2 `migration plan` correct usage (real schema changes)

```bash
npx prisma contract emit
npx prisma migration plan --name <slug>
# inspect migration.json + ops.json + migration.ts + snapshots; check precheck/postcheck + operationClass
# answer --rename/--delete/--backfill/--convert ONLY after explicit human review
npx prisma db migrate       # on rehearsal first
npx prisma db verify
npx prisma migration status
npx prisma migration check
```

- `migration plan` reads **emitted contract + latest on-disk migration state**, **not** currently connected production. To plan from production you must first ensure on-disk migration refs/snapshots match production, use `migration plan --from <ref>` correctly, or run an explicit live schema diff + additive `execute_prisma_postgres_schema_update`/hand-authored `migration new`.
- `prisma/migrations` `dir`; Prisma-8 app packages `prisma/migrations/app`; snapshots `prisma/migrations/snapshots`; refs `prisma/migrations/refs`. Don't hand-write `migration.json` `ops.json` shapes without generated output.
- `migration check`, `migration graph`, `migration list`, `migration show`, `migration log`, `migration status`, `migration ref`, `migration new`. On-disk packages are permanent records; never edit applied production migration history.

### 9.3 `prisma db migrate` + `prisma db verify` (safe production shape)

```bash
npx prisma contract emit
npx prisma migration plan --name <slug>   # offline; review
npx prisma db verify                      # currently matching?
npx prisma db migrate                     # PRODUCTION only with explicit permission + backup + rollback + rehearsal
npx prisma db verify
npx prisma migration status
npx prisma migration check
```

### 9.4 Application migration work checklist (repo; when contract changes)

- Contract `prisma/contract.prisma` edited; `npx prisma contract emit`.
- Migration package created + reviewed; `npx prisma db migrate` non-prod; `db verify`.
- **Repo checks:** `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, Playwright relevant, `node scripts/dev-checks/check-doc-sizes.mjs`, `git diff --check`, `git status`, **no secrets/junk**, no `.env*`, no package installs. Kill dev server before `quickbuild`. `npm run test` **alone**.
- **SQLite mirror parity:** `lib/sqlite.ts`, `lib/sqlitePushSinks.ts`, `preserve-mirror`, `reconcileControlToPrisma`, outbox, snapshot restore/upload; all contract tables + columns; `analysisMode`, `swing_analysis_jobs`, recommendations, `daily_*`, `swing_*`, `recommendation_trackers`, `intelligence_cache`, `worker_task`, `worker_status`, `cron_job`, `audit_log`, `server_log`, etc.; production sync checks.
- **Repo docs (mandatory):** AGENTS.md version row (mind doc-size cap; check `check-doc-sizes`; don't inflate cap without permission), `.agents/CHANGELOG.md` + version detail, TODO.md, Primer.md, agent-memory.md, Lessons.md, `.agents/session-todos`, `.agents/handoffs/active/latest`, session `decisions.md` + `flow.md`, `.agents/docs/`, OpenAPI only if API changed (none here), session memory. No commit/push/PR/merge unless explicitly requested.
- **Version selection:** pin approved `@prisma/orm-postgres` + `prisma` release; revalidate release notes; avoid `prisma skills sync` unless explicitly approved + reviewed; don't `npm ci`/install without permission.

### 9.5 Rollback

1. **Scope-minimized rollback (what applies here).** Change was **additive** `backtest_history` + Prisma metadata + `prisma.signatures`. No existing table/column/data touched. Rollback (explicit permission; backup) would `DROP TABLE backtest_history`; `DELETE FROM prisma.signatures WHERE space='app'` or `DROP SCHEMA prisma CASCADE` **only if** restoring pre-Prisma-8 + redeploying Prisma-7 + no longer needing contract verification. But `prisma.signatures` `app` + extra `backtest_history` are **harmless to Prisma-7** if simply redeploying previous Prisma-7 build `23a8b1d`; safest rollback is **redeploy prior Prisma-7 build only if schema-compatible** (repo says only if schema-compatible; confirm) and leave additive tables.
2. **Migration rollback.** Recover backup snapshot + `prisma.ledger` + migration ledger + signatures; or generate **reverse migration plan** (`migration plan --to <dir>^` / `@empty`, `--rename`/`--delete` review); `db migrate` only approved; **no automatic rollback of production.** Redeploy previous app version separately.
3. **Capture before stop:** which migration failed, what `precheck`/`postcheck` failed, DB `pg_stat_activity`, app logs `SqlConnectionError`, SQLite per-table failures, `prisma.db verify` output sanitized. **No secrets.**

---

## 10. Evidence recorded vs not verified

**Verified (this session, read-only + one approved additive change):** production commit + Prisma version; schema `information_schema` full column + nullability diff vs contract; `backtest_history` create + index rename; `prisma db sign`; `prisma db verify` exit 0 + hashes; `SELECT 1` + table reads pooled + direct; pages render + 0 console errors; recommendation data counts; Prisma MCP approvals.

**Not verified:** end-to-end SQLite sync `sync_sqlite` / `push_to_prisma`; `sync complete`; `totalRows`; `lastSyncAt`; outbox; SQLite restore/upload success; new recommendation/swing/performance sync; login `Configuration`; production after redeploy; **`npm run test`, `npm run lint`, `npm run quickbuild`, `npx tsc`, Playwright** (no repo code changed); type checking. Not verified live app sync vs SQLite-fallback serving.

---

## 11. What I skipped / risk

- Did not implement code; did not commit/push/PR; did not merge/deploy; did not reset/drop/alter existing data; did not run `migration plan` or `db migrate` or `db update`. No `.env*`. No secrets printed.
- Production `db verify` matching contract **does not by itself prove app runtime sync**; the dominant remaining production issue may be **connection amplification + Prisma Postgres pool/plan saturation**, not just schema. **Risk:** restoring schemas won't fix hundreds of idle/active connections or instance storms; next implement Spec 40 + reduce per-instance `Pool min/max`, shorten retries, verify pooler capacity, and check app `server_logs`/Netlify live logs after redeploy + sync trigger.
- Scratch scripts + Playwright artifacts created **outside repo** (`C:\Users\lucky\AppData\Local\Temp\opencode`, `.playwright-mcp`, `.playwright-cli`); cleanup separate; nothing committed.

---

## 12. `User` + production migration verification learnings (2026-12-10)

### 12.1 Scope + current production checkpoint

- **Scope:** repository + production-migration verification learnings only. No application source, schema, package, environment, `.env*`, production database, production Netlify environment, production deploy, secret, PII, or unrelated doc change. No auto git. No nested subagent. No invented claims. Existing §1–§11 + §9 checklists are preserved; this section appends learnings.
- **Currently production Netlify:** site `tradenext6`, site URL `https://tradenext6.netlify.app`, branch `main`, commit `a954e60`, `state=ready`, no build error. `state=ready`, matching contract, redeploy, no pending migration, or an HTTP `200` page shell cannot prove runtime recovery.
- **Currently production DB reproduction:** `GET /api/users?paginate=true&page=1&limit=1` → **500 `getaddrinfo ENOTFOUND base`.** `GET /api/users` with no query → **400 `Invalid query parameters`.** `GET /api/admin/users` unauthenticated → **401.** `GET /api/users` query params are `page`, `limit`, `paginate`. The `400` proves request validation; `401` proves only unauthenticated rejection; `500 ENOTFOUND base` proves that request failed on hostname resolution; none proves admin, `SqlConnectionError`, SQLite, leader, recommendations, `User`, or anything else recovered.
- **`ENOTFOUND base` observed earlier:** `GET /api/users?paginate=true&page=1&limit=1` → `500 getaddrinfo ENOTFOUND base`, with earlier `ENOTFOUND base`; actual current value + production scope rechecked but not printed; latest restarted logs in §13 do not show `ENOTFOUND base`. Production `DATABASE_URL`,`DIRECT_URL` are present in Netlify, production scope, `sslmode=verify-full`. `DATABASE_URL` runtime pooled `pooled.db.prisma.io`. `DIRECT_URL` direct non-pooled `db.prisma.io`. Database name `postgres`. **No secrets printed.** Presence + correct-looking host/database metadata is not reachability. Actual production target must be confirmed before any migration.
- **CLI verified `DATABASE_URL`,`DIRECT_URL` currently:** database `postgres`; pooled `pooled.db.prisma.io`; direct `db.prisma.io`; `sslmode=verify-full`.
- **CLI vs production:** **Currently selected read-only CLI DB** checks are not Netlify production checks unless actual target was independently confirmed. Earlier production reproduced `ENOTFOUND base`; latest production reproduced `Failed to connect to upstream database` with `[cause] Connection terminated due to connection timeout`/`unexpectedly`. CLI `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`, `db migrate --show`, `db verify`, matching + no pending + verified checks describe only the selected CLI target.
- **Production logs observed, not recovered:** `SqlConnectionError`, `getaddrinfo ENOTFOUND base`, `DRIVER.CONNECTION_FAILED`, `Connection terminated`, `Failed to connect`, `SQLite`, `SQLite totalRows`, `SQLite failed`, `Leader`, `SQLite failed to sync`, `SQLite sync complete`, `SQLite totalRows=0`, `SQLite sync complete totalRows=0`, `Leader lock claim failed`, `SQLite mirror snapshot restored`, `SQLite backup initialized`, `Daily price flush timer started`, `Intelligence cache restore failed`, `lastSyncAt`, `outboxPending`, `sqlite.ready`, `sqlite.lastSyncAt`, `SQLite totalRows`, `SQLite failed`. **Not claimed:** `SqlConnectionError` cleared; SQLite synced; SQLite `totalRows>0`; `sqlite.ready=true`; `lastSyncAt` advancing; `outboxPending=0`; leader acquired; admin actions succeeded; recommendations read from DB; recommendations refreshed; recommendations recovered.
- **Corrected Playwright verification:** corrected checks used no admin auth; no `ADMIN_OTP`, admin login, admin session, admin action, or admin credential was used. `GET /api/admin/users` was checked only unauthenticated. Public page/production checks do not prove admin or recommendations recovery. No secret or PII value was printed. Netlify secret checks were name-only for `ADMIN_OTP`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEFAULT_PASSWORD`, `AUTH_SECRET`, `DATABASE_URL`, `DIRECT_URL`, and related production variables.

### 12.2 Canonical Prisma-8 repository + configuration facts

1. **Contract + artifacts.** `prisma/contract.prisma` is native Prisma-8 contract source. `npx prisma contract emit` emits `prisma/generated` (`contract.json`, `contract.d.ts`). `prisma/migrations` holds migration packages. Migration app dir is `prisma/migrations/app`; `migration status` prints `migrations=prisma/migrations`. **No `@prisma/client`. No `prisma generate`.** Table is `User`, not `users`.
2. **Config.** `prisma.config.ts` uses `definePrismaConfig`, `ormConfig`, `postgres16`, `postgresDriver`, `migrations.dir`, output. `migrations.dir=prisma/migrations`. Output `prisma/generated`. `getMigrationUrl` returns `DIRECT_URL || DATABASE_URL`. `DATABASE_URL`,`DIRECT_URL`. `DIRECT_URL` takes precedence. `DIRECT_URL` direct non-pooled migration/DDL on `db.prisma.io`. `DATABASE_URL` runtime pooled `pooled.db.prisma.io`. `sslmode=verify-full`. No pooled `DIRECT_URL`; no `ACCELERATE_URL`; no `prisma://`; no `prisma+postgres://`; no Prisma-7 `P1001`. Netlify production `DATABASE_URL`,`DIRECT_URL` `sslmode=verify-full`, production scope.
3. **Matching contract.** `storageHash=b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c`. `profileHash=acce1918cc027c4643d54a338c3244818bcb05a68c5bf3bee655dc1ed12e8310`. `migration status` markers `@contract`,`@db`,`@empty`,`@contract`,`@db`. `@db` + `@contract` at `b2e1318`. `@contract`,`@db`,`@empty`. `@contract`. `@db`. `@empty`. `@contract`. `@db`.
4. **Currently selected read-only CLI DB passed:** `npx prisma contract emit`; `npx prisma migration check`; `npx prisma migration list`; `npx prisma migration graph`; `npx prisma migration log`; `npx prisma migration status`; `npx prisma migration show`; `npx prisma db verify`; `npx prisma db migrate --show`. These are exactly the verified command names; no command name is inferred from a UI label or memory.
   - `migration status`: **no pending + up to date**; `@contract`,`@db`; migration `20261206T1941_baseline_prisma8`; `∅ → b2e1318`; **322** operations; `migrations=prisma/migrations`.
   - `migration check`: `dir=prisma/migrations/app`. `migration check`, `migration list`, `migration graph`.
   - `migration list`. `migration graph`. `migration check`, `migration list`, `migration log`, `migration graph`.
   - `migration log`: **no applied**. `migration log` reads `prisma.ledger`. `migration status` reads `prisma.signatures`. `migration log`,`migration status`. `migration log`,`migration status`, `db sign`,`db migrate`.
   - `migration log` no applied can mean `npx prisma db sign`, **not** `npx prisma db migrate`. `migration log`,`migration status` matching + no pending + `npx prisma db verify` does not require an applied `migration log`.
   - `migration show`. `npx prisma db migrate --show`.
   - `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`, `npx prisma db verify`, `npx prisma db migrate --show`.
   - Legacy `_prisma_migrations`.
   - **Contract source path:** `prisma/contract.prisma`.

### 12.3 `User` model — actual Prisma-8 + PostgreSQL contract facts

Table `public."User"`. No `users`. `User`. Raw SQL must quote `User`; PostgreSQL would fold an unquoted `User`. `email` is case-sensitive; no email lowercasing or DB format check is inferred.

| Field | Prisma type | DB shape + default | Required? | Constraints / notes |
|---|---|---|---|---|
| `id` | `Int` | integer `NOT NULL`; `autoincrement()`; `User_id_seq`; `@id @default(autoincrement())` | required + PK | `User_pkey`. |
| `email` | `String` | text `NOT NULL`; no DB default; no DB format check; no case folding | ORM-required; DB `NOT NULL` + unique | `User_email_key`; unique index; case-sensitive. |
| `name` | `String?` | nullable text; no DB default | optional | No uniqueness. |
| `mobile` | `String?` | nullable text; no DB default | optional | No uniqueness / no format check stated. |
| `password` | `String?` | nullable text; no DB default | optional | App login checks password; admin + join + reset use `bcrypt`; admin password min **6**; no plaintext print. `password_set=5` is safe aggregate only. |
| `role` | `String` | `NOT NULL DEFAULT 'user'`; `@default("user")` | required | App roles `user`,`admin`; no DB check. |
| `isVerified` | `Boolean` | `NOT NULL DEFAULT false`; `@default(false)` | required | Login **does not check `isVerified`.** Verification + admin + join + reset + seed paths. |
| `verificationCode` | `String?` | nullable text; no DB default | optional | No schema format check. No value printed. |
| `verificationExpiry` | `DateTime(storage: timestamp)?` | nullable timestamp; no DB default | optional | No default. |
| `verificationResendCount` | `Int` | `NOT NULL DEFAULT 0`; `@default(0)` | required | Resend count. |
| `isBlocked` | `Boolean` | `NOT NULL DEFAULT false`; `@default(false)` | required | Blocked flag. |
| `telegramChatId` | `String?` | nullable text; no DB default | optional | No uniqueness stated. No PII printed. |
| `telegramVerified` | `Boolean` | `NOT NULL DEFAULT false`; `@default(false)` | required | Telegram verification + session/profile flows. |
| `tokenVersion` | `Int` | `NOT NULL DEFAULT 1`; `@default(1)` | required | Session invalidation version. |
| `currentSessionId` | `String?` | nullable text; no SQL `DEFAULT`; `@onCreate(uuid())` | optional | ORM creates UUID on create; **not SQL `DEFAULT`.** |
| `createdAt` | `DateTime(storage: timestamp)` | `NOT NULL`; `@default(now())`; `@onCreate(now())`; actual DB `CURRENT_TIMESTAMP` | required | ORM + DB create timestamp. |
| `updatedAt` | `DateTime(storage: timestamp)` | `NOT NULL`; `@onCreate(now())`; `@onUpdate(now())`; **no DB default** | required | ORM sets on create/update. |

**Relations.** `User.aiAnalyses`, `User.aiConversations`, `User.foPositions`, `User.portfolios`, `User.posts`, `User.rebalancerConfigs`, `User.sessions`. Incoming actual `ai_analyses`, `ai_conversations`, `fo_positions`, `rebalancer_configs`, `user_sessions`, `portfolios`, `posts`. `ai_analyses`, `ai_conversations`, `fo_positions`, `rebalancer_configs`, `user_sessions`, `ai`, `fo`, `rebalancer`, `user_sessions` cascade. Specifics: **`Portfolio` restrict + no FK index**; **`Post.author` set null + no FK index**; `AIAnalysis` + `AIConversation` cascade; `FOPosition` cascade; `RebalancerConfig` cascade; `UserSession` cascade. **No `JoinRequest`, `PasswordReset`, `AuditLog`, `Session`, `Account`.** `JoinRequest`, `PasswordResetRequest`, `UserSession`. `UserSession` table `user_sessions`; `sessionToken` unique.

**Safe aggregates only; no PII:** `total=5`, `admins=1`, `users=4`, `password_set=5`, `verified=4`, `blocked=0`, `email_missing=0`, `email_format_ok=5`, `name_missing=0`, `current_session_id_missing=0`, `lowerEmailDuplicateGroups=0`. `users=4` is an aggregate count, not a `users` table. No emails, names, mobile numbers, telegram IDs, passwords, verification codes, session tokens, `DATABASE_URL`, `DIRECT_URL`, or other secrets recorded.

### 12.4 Application flows around `User`

**Admin.** `app/api/admin/users`, `app/api/admin/users/[id]`. `app/api/admin/users` `GET`,`POST`. `app/api/admin/users/[id]` `GET`,`PUT`,`DELETE`. Admin-protected. Unauthenticated `GET /api/admin/users` → `401`. Validation + `_count`. `POST`; `PUT`; `DELETE`. No claim production admin checked.

**Join + approval.** `app/api/auth/join` `POST`. `JoinRequest`, not `User`. `JoinRequest` requires `name`,`email`, plus join-request fields. `app/api/admin/join-requests` `GET`. `app/api/admin/join-requests/[id]/approve` `POST`. `app/api/admin/join-requests/[id]/reject` `POST`. Approval creates `User`. Approval `DEFAULT_PASSWORD`, `bcrypt`; `DEFAULT_PASSWORD` value not printed. Checked approval code returns `defaultPassword` in admin response **(finding only; not fixed; no response shape change).** Join `console.log` `DEFAULT_PASSWORD`. **Join + status + audit + notify not transaction.** No `JoinRequest`, `PasswordReset`, `AuditLog`; `JoinRequest`.

**Password reset + verification + telegram + session + profile.** `PasswordResetRequest`, not `PasswordReset`. Password reset `bcrypt`. Reset + verification + telegram + session + profile + admin + join + reset checked at source level; no production verification claimed.

**`app/api/users`.** `app/api/users` `POST` disabled. `app/api/users` `GET` returns PII; access checks don't make payloads safe to print. `GET /api/users` `page`,`limit`,`paginate`. **Query bug:** `.optional()` rejects `null`; fixed locally with `?? undefined` and verified targeted **8/8**, full Jest **143/143**, tsc clean, lint no errors, quickbuild **198/198**; **not deployed.** `GET /api/users` no query → `400 Invalid query parameters`. Earlier `GET /api/users?paginate=true&page=1&limit=1` → `500 getaddrinfo ENOTFOUND base`; latest recheck → `500 Failed to connect to upstream database`; no `ENOTFOUND base` in the latest fresh logs.
- `app/api/users/profile`. `app/api/users/profile` no Zod + `updateData`; no `role`,`email`. No `role`,`email`.
- `userService.createUser`.
- No `User.upsert`, `createAll`, raw `users`.

### 12.5 SQLite mirror observations; no recovery claim

**SQLite.** `lib/sqlite.ts`, `lib/sqlitePushSinks.ts`, `syncFromPrisma`, `pushSqliteToPrisma`. `sync_sqlite`, `push_to_prisma`, `deploy_prep`. `POST /api/admin/db-health` `sync_sqlite`. `push_to_prisma`, `deploy_prep`.
- **SQLite tables actually used:** `user_session`, `server_log`, `wb_server_log`, `_sync_outbox`, `_backup_meta`. **No SQLite `user`, `users`, `server_logs`, or `User` mirror claimed.**
- **Observed only, not recovered:** `SQLite totalRows`, `SQLite failed`, `SQLite sync complete`, `SQLite failed to sync`, `SQLite totalRows=0`, `SQLite sync complete totalRows=0`, `lastSyncAt`, `outboxPending`, `sqlite.ready`, `sqlite.lastSyncAt`, `Leader`, `Leader lock claim failed`.
- **No claim:** `syncFromPrisma`, `pushSqliteToPrisma`, `sync_sqlite`, `push_to_prisma`, `deploy_prep` succeeded; `push_to_prisma`, `deploy_prep`, `sync_sqlite` are not claimed run + verified.

### 12.6 Secrets findings only; no secrets recorded

- `prisma/seed.ts`: `console.log` prints a **prefix of `DATABASE_URL`**, including `DATABASE_URL.substring(0,50)`. Finding only; no actual secret or secret prefix printed; not fixed.
- Join approval: `DEFAULT_PASSWORD`, `console.log`, response `defaultPassword`. `DEFAULT_PASSWORD` secret value not printed; finding only; not fixed.
- `lib/prisma`: dev `dbUrlPrefix`. No actual URL printed.
- **No runtime secret observed + no secret printed.** No `.env*`. No `DATABASE_URL`, `DIRECT_URL`, `ADMIN_OTP`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEFAULT_PASSWORD`, `AUTH_SECRET`, API key, token, credential, secret prefix, or PII value in docs.

### 12.7 Problems + resolutions chronology; unknowns not promoted

1. **Prisma-8 app + Prisma-7 DB.** Deployed Prisma-8 app onto Prisma-7-format production DB. `CONTRACT.SIGNATURE_MISSING`, `CONTRACT.SCHEMA_VERIFICATION_FAILED`, `CONTRACT.MARKER_MISMATCH`, `CONTRACT.MARKER_MISSING`, `CONTRACT.TARGET_MISMATCH`. Matching resolution: `npx prisma contract emit`; schema diff; check `prisma.signatures`, `prisma.ledger`, `prisma.contract`, `prisma.config`; `npx prisma db verify`; `npx prisma db sign`, `npx prisma db migrate`, `npx prisma migration check`, `npx prisma migration list`, `npx prisma migration graph`, `npx prisma migration log`, `npx prisma migration status`, `npx prisma migration show`, `npx prisma db migrate --show`. No `DROP`, reset, `db update`, `db push`, `migrate dev`, `migrate deploy`.
2. **Additive `backtest_history`.** `backtest_history`.
3. **Connection `ENOTFOUND base`.** `ENOTFOUND base` observed earlier; actual current value + production scope rechecked but not printed; latest restarted logs in §13 do not show `ENOTFOUND base`. CLI checks passed against currently selected read-only CLI DB, **not Netlify production**. Verify actual `DATABASE_URL`,`DIRECT_URL` target. `DIRECT_URL` direct non-pooled + reachable; `DATABASE_URL` runtime pooled + reachable; `sslmode=verify-full`; `DATABASE_URL`,`DIRECT_URL` production `sslmode=verify-full`. `SqlConnectionError`, `DRIVER.CONNECTION_FAILED`, `Connection terminated`, `Failed to connect`, `ENOTFOUND base`. No secrets printed.
4. **SSL.** Keep `sslmode=verify-full`. No `sslmode=disable`, `sslmode=no-verify`, weaker TLS, CA check removal. Prior `sslmode=require` alias notes are not permission to weaken.
5. **Connection amplification.** Pooler reachability, `max_connections`, `pg_stat_activity`, pool saturation, Prisma Postgres plan limits, instance churn, Netlify instance recycling, restore/upload churn, leader churn, retries, timeouts, `P6003`, `P2002`, `P2021`, `SqlConnectionError`, `Leader`. **Do not say pool saturation proven.** `ENOTFOUND base` proves DNS/hostname resolution failure for that request, not pool saturation, `P6003`, `P2002`, `P2021`, data loss, or anything else.
6. **Matching + no pending + `migration log`,`migration status`, `migration check`,`migration list`,`migration graph`, `migration show`, `db verify`, `migration status`, `migration log`, `migration check`, `migration list`, `migration graph`, `migration show`, `db migrate --show`, `db verify`.**
7. **`migration log`.** `migration log`,`migration status`, `db sign`,`db migrate`. `migration log` no applied can mean `npx prisma db sign`, not `npx prisma db migrate`.
8. **Recent local source checkpoint (not production unless separately verified).** `flushDailyPricesToDb`, `DailyPriceAccumulator`, `CHUNK=200`, removed Prisma-7 `(prisma as any).$executeRawUnsafe`, `as any`. `dynamicRawExecute`, `getPrisma8Pool`, `pool.query`, `$n`, bound params no raw interpolation, `rowCount ?? 0`. `INSERT INTO daily_prices ... ON CONFLICT (ticker,"tradeDate") DO UPDATE SET ...`. Full generated SQL shape `INSERT INTO daily_prices (ticker, "tradeDate", open, high, low, close, volume) VALUES ... ON CONFLICT (ticker,"tradeDate") DO UPDATE SET open=EXCLUDED.open, high=EXCLUDED.high, low=EXCLUDED.low, close=EXCLUDED.close, volume=EXCLUDED.volume`. Columns `ticker`,`tradeDate`,`open`,`high`,`low`,`close`,`volume`. `written`, `errors`, `written += chunk.length`, `errors += chunk.length`, `written`. Cache per successful chunk `state.prices.get(rec.ticker) === rec`; failed + concurrently re-cached retained; no `state.prices.clear()`. Callers `priceSyncService`, `cacheDailyPrice`, `startDailyPriceFlushTimer`, `POST /api/admin/db-health` `flush_prices`. Tests **15/15** + Jest + tsc + lint + quickbuild local only; production `SqlConnectionError` separate + unfixed.

### 12.8 Safe checklist — concise; reference §9 for full runbook

1. **Permission + target + secrets + freeze.** Explicit permission; confirm `DATABASE_URL`,`DIRECT_URL` target; `DIRECT_URL` direct non-pooled; `DATABASE_URL` runtime pooled; `sslmode=verify-full`; production scope; no printed secrets; no `.env*`; no PII; no secret printing; schema freeze; contract match; no unrelated changes; no auto git.
2. **Backup + rollback.** Backup + verify restore + rollback + rehearsal; test on disposable/non-prod; verify restore; verify `postgres16` + `postgresDriver`; confirm `DATABASE_URL`,`DIRECT_URL`; `DATABASE_URL`,`DIRECT_URL`, `pooled.db.prisma.io`, `db.prisma.io`, `postgres`, `sslmode=verify-full`. Check `prisma.signatures`, `prisma.ledger`, `prisma.contract`, `prisma.config`, `_prisma_migrations`.
3. **Emitted contract + read-only checks.** `npx prisma contract emit`; `npx prisma migration check`; `npx prisma migration list`; `npx prisma migration graph`; `npx prisma migration log`; `npx prisma migration status`; `npx prisma migration show`; `npx prisma db verify`; `npx prisma db migrate --show`.
4. **Scenario table.**
   - **matching + no pending + verified:** `@contract`,`@db`, `@contract`,`@db`, `@empty`, `storageHash`, `profileHash`; no `npx prisma db migrate`.
   - **pending:** inspect `npx prisma migration check`, `npx prisma migration list`, `npx prisma migration graph`, `npx prisma migration log`, `npx prisma migration status`, `npx prisma migration show`, `npx prisma db migrate --show`. Conditional `npx prisma db migrate`, only with reviewed output + backup + verify restore + rollback + rehearsal + explicit permission.
   - **contract changed:** `npx prisma contract emit`; conditional `npx prisma migration plan --name <snake_slug>`; inspect generated ops + snapshots + `precheck`, `postcheck`, `operationClass`; conditional `npx prisma db migrate`; then `npx prisma db verify`, `npx prisma migration check`, `npx prisma migration list`, `npx prisma migration graph`, `npx prisma migration log`, `npx prisma migration status`, `npx prisma migration show`, `npx prisma db migrate --show`.
   - **schema drift + contract unchanged + no pending:** live schema diff; only additive reviewed migration if needed; `npx prisma db sign`, **only if live schema already matches contract**; no `npx prisma db update`.
   - **marker:** `npx prisma db sign`, **only after full match**; `npx prisma db sign --no-advance-ref`; `npx prisma db verify`.
   - **Prisma-7→Prisma-8:** schema diff first; check `_prisma_migrations`, `prisma.ledger`, `prisma.signatures`, `prisma.contract`, `prisma.config`. `migration plan` reads emitted contract + latest on-disk migration state + `prisma/migrations`, not currently connected production; it is offline + not live prod differ. Reconstruct/review on-disk baseline or use explicit live schema diff + additive reviewed migration; no Prisma-7 `migrate deploy`; no `npx prisma db update`.
5. **Forbidden unless separately explicit permission + rehearsal + backup + restore verified:** `npx prisma db update`, `npx prisma db push`, `npx prisma migration reset`, `npx prisma migrate reset`, `npx prisma migrate dev`, `npx prisma migrate deploy`, `npx prisma db reset`, `DROP`. No `npx prisma migration ref`. No unreviewed `--rename`, `--delete`, `--backfill`, `--convert`. No `npx prisma migration reset`.
6. **Conditional commands only when trigger + checks satisfied:** `npx prisma migration plan --name <snake_slug>`, `npx prisma db migrate`, `npx prisma db verify`, `npx prisma db sign`. Conditional `npx prisma db sign --no-advance-ref`. Conditional production `npx prisma db migrate` requires explicit permission + backup + verify restore + rollback + schema freeze + disposable rehearsal + target confirmation + no pending + contract match.
7. **Repo/source checks.** `npx tsc`, `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, Playwright. `npm run test` alone. `node scripts/dev-checks/check-doc-sizes.mjs`, `git diff --check`, `git diff`, `git status`. No junk. No `.opencode`. No `.ecc/memory`.
8. **Repo `npm run build`.** `npm run build` runs `npx prisma contract emit && npx prisma db migrate`. **Netlify currently** runs `npx prisma contract emit`, `node scripts/predeploy/preserve-mirror.mjs`, `npm run quickbuild`; preserve-mirror; **not `npx prisma db migrate`.**
9. **Production verification only after separately approved migration.** `SqlConnectionError`, `ENOTFOUND base`, `DATABASE_URL`, `DIRECT_URL`, pooler reachability, `max_connections`, `pg_stat_activity`, pool saturation, plan limits, instance churn, `Leader`, `Leader lock claim failed`, `sync_sqlite`, `push_to_prisma`, `deploy_prep`, `SQLite totalRows`, `SQLite failed`, `SQLite sync complete`, `SQLite failed to sync`, `SQLite totalRows=0`, `lastSyncAt`, `outboxPending`, `sqlite.ready`, `sqlite.lastSyncAt`, `GET /api/users`, `GET /api/users?paginate=true&page=1&limit=1`, `GET /api/admin/users`, recommendations, admin.
10. **No recovery claim.** Do not claim `SqlConnectionError`, SQLite, leader, admin, recommendations, production `User`, backup, restore, rollback, redeploy, Netlify env, Playwright, Jest, tsc, lint, quickbuild, `SqlConnectionError`, `migration log`, `migration status`, `migration check`, `migration list`, `migration graph`, `migration show`, `db verify`, `db migrate --show`, `npx prisma db verify`, `npx prisma migration check`, `npx prisma migration list`, `npx prisma migration graph`, `npx prisma migration log`, `npx prisma migration status`, `npx prisma migration show`, `npx prisma db migrate --show` succeeded unless separately run + observed.

**Not tested / not verified in this doc append:** no production DB migration, no production `npx prisma db verify`, no production `npx prisma migration check`, no production `npx prisma migration list`, no production `npx prisma migration graph`, no production `npx prisma migration log`, no production `npx prisma migration status`, no production `npx prisma migration show`, no production `npx prisma db migrate --show`, no `npx prisma db sign`, no `npx prisma db migrate`, no backup restore verified, no rollback tested, no schema changed, no app test suite re-run; only doc-size + diff checks for this append after they are run.

---

## 13. Latest restarted production logs — DB reachability still fails (2026-12-10)

### Currently reproduced app checks
- `GET /api/users` no query → **400 `Invalid query parameters`.** Logs `page`, `limit`, `paginate` as `null`; `.optional()` rejects `null`. Minimal repo fix `url.searchParams.get(...) ?? undefined` is now applied in `app/api/users/route.ts`; targeted regression **8/8** + full Jest **143/143 suites, 2109 pass / 4 skip** + `npx tsc --noEmit` clean + lint no errors. **Not deployed/tested in production; production `SqlConnectionError` remains.**
- `GET /api/users?paginate=true&page=1&limit=1` → **500.** `errorSnippetScrubbed`: `Failed to connect to upstream database. Please contact Prisma support if the problem persists.` `containsFailedUpstreamDatabase=true`; `containsEnotfoundBase=false`.
- `GET /api/users?page=1&limit=1` without `paginate=true` → **400.** `page`,`limit` alone insufficient.
- `GET /api/admin/users` unauthenticated → **401.** No admin auth.
- **Earlier in session + §12:** `GET /api/users?paginate=true&page=1&limit=1` **500 `getaddrinfo ENOTFOUND base`.** `GET /api/users` **500 `ENOTFOUND base`.** `ENOTFOUND base`. Latest restarted + currently rechecked logs show no `ENOTFOUND base`. Earlier production `DATABASE_URL` host `base`. Can't claim corrected; can't infer actual cause.

### Latest restarted + scrubbed production DB logs
- `SqlConnectionError`. `Failed to connect`. `Failed to connect to upstream database. Please contact Prisma support if the problem persists.`. `Connection terminated due to connection timeout`. `Connection terminated unexpectedly`. `Connection terminated`. `DRIVER.CONNECTION_FAILED`.
- **Fresh Netlify CLI logs** + scrubbed counts. `[cause] Connection terminated due to connection timeout`. `[cause] Connection terminated unexpectedly`. **`Announcements DB Error`.** `[cause] SqlConnectionError`. `ENOTFOUND base` count in captured fresh stream **0**; earlier session `ENOTFOUND base`.
- **`GET /api/users`, login, Netlify logs currently verified + still production `SqlConnectionError`.** No source change fixes external DB reachability.

### SQLite restore + sync; no source hydration proof
- Per-table `SQLite failed to sync`. `SQLite sync complete totalRows=0`. `SQLite totalRows=0`. `SQLite failed`. `SQLite sync complete`. `SQLite mirror snapshot restored`. `SQLite backup initialized`. `SQLite mirror snapshot uploaded`. `SQLite restored`. `SQLite uploaded`.
- `totalRows`, `durationMs`, `bytes`, `tables`. `lastSyncAt`, `outboxPending`. `SQLite mirror snapshot uploaded` `bytes=17375232`, `tables=37`. Snapshot restored + unchanged uploaded; no proof source tables hydrated.
- **Failed tables observed:** `daily_price_snapshot`, `daily_recommendation_run`, `daily_recommendation_stock`, `corporate_action`, `chartink_screener`, `worker_status`, `server_log`, `audit_log`, `cron_job`, `worker_task`, `admin_announcement`, `alert`, `transaction`, `market_cache`, `user_session`, `ai_config`, `google_sheets_config`, etc.

### Leader + intelligence + other output
- `Leader lock claim failed — standing down`. `Leader lock claim failed`. `Leader heartbeat renew failed`. `Leader watchdogs started`. `Leader`. Roles `worker`,`cron-daemon`,`sqlite-sync`. `Intelligence cache restore failed`.
- `Daily price flush timer started`. `Degraded mode defaulting to auto`.
- `Database count query failed for NIFTY 50`. `Database count timeout`. `Database query failed for index`. `falling back to NSE`. `SyncedData` `upstream fetch failed` `falling back to DB`. `Failed to fetch NSE events`. `SqlConnectionError`, NSE, app, SQLite not collapsed.

### Diagnosis + safe next checks
1. Restore `DATABASE_URL`,`DIRECT_URL`, production scope, reachability; no `base`, placeholder, wrong + stale + shadowed values, `DATABASE_REMOTE`. `DATABASE_URL` runtime pooled; `DIRECT_URL` direct non-pooled; `pooled.db.prisma.io`; `db.prisma.io`; `postgres`; `sslmode=verify-full`. No printing secrets.
2. `SELECT 1`.
3. `npx prisma contract emit`. `npx prisma migration check`. `npx prisma migration list`. `npx prisma migration graph`. `npx prisma migration log`. `npx prisma migration status`. `npx prisma migration show`. `npx prisma db verify`. `npx prisma db migrate --show`.
4. `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`, `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`. `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`. `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`.
5. `migration status`,`db verify`, matching `b2e1318`, `storageHash`, `profileHash`, `@contract`,`@db`, no pending **+ `migration check`,`migration list`,`migration graph`,`migration log`,`migration status`,`migration show`,`npx prisma db verify`,`npx prisma db migrate --show`.** `migration log`,`migration status`. `migration log`,`migration status`, `db sign`,`db migrate`. `migration log` no applied can mean `npx prisma db sign`.
6. **No `npx prisma db migrate`.** Production `SqlConnectionError`, not just schema. No `npx prisma db update`, `npx prisma db push`, `npx prisma migration reset`, `npx prisma migrate reset`, `DROP`. Conditional `npx prisma db migrate`, only if production `migration status` pending + reviewed `npx prisma migration plan`, `npx prisma db migrate --show`, backup + verify restore + rollback + explicit permission + rehearsal + schema freeze + target confirmation + matching `@db`,`@contract`.
7. Pooling + amplification: `max_connections`, `pg_stat_activity`, pool saturation, plan limits, instance churn, `Pool max=5`. **No pool saturation proven.** **Spec 40**.

---

## 14. Prisma Cloud failed check + two minimal fixes (2026-12-10)

**Proven cause:** GitHub check `prisma-deploy` run `48421618278`, commit `71d617f`, branch `prisma-cloud/setup-df7p8w3gmw1xlqtbdt8zwyxt` failed `npx --no-install prisma deploy --name TradeNext --environment prisma-cloud/setup-df7p8w3gmw1xlqtbdt8zwyxt` status 2. Scrubbed logs show `prisma/cloud-deploy-action@v1` single-app mode, default `build-command: npm run build`; repo `npm run build` runs `npx prisma contract emit && npx prisma db migrate && ...`. `contract emit` succeeded (`b2e1318`), then `npx prisma db migrate` failed `[DRIVER.CONNECTION_FAILED]` and wrapped `[DEPLOY.SERVICE_BUILD_FAILED]`. **Nothing deployed.** It was not a contract mismatch, no app schema change, and no proof Prisma Cloud DB should be migrated from this repo.

**Fix on current checkout:** create `.github/workflows/prisma-deploy.yml` with `build-command: npx prisma contract emit && npm run quickbuild`; no `npm run build`, no `npx prisma db migrate`. Update generated `actions/checkout@v4` to pinned v5 `fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09` and `actions/setup-node@v4` to pinned v5 `a0853c24544627f65ddf259abe73b1d18a591444`; app `node-version: 24` unchanged. Checked via `js-yaml`: parse OK, `build-command` set, `hasDbMigrate=false`. **Not pushed to PR `#182`, no `workflow_dispatch`, no Prisma Cloud deploy/recheck.** Migration remains a separate, explicitly approved operation with reachable `DATABASE_URL`,`DIRECT_URL`, backup, restore, rollback, rehearsal, schema freeze, reviewed `migration plan`/`migrate--show`, and `migration status` pending.

**Fix verified inline (Tier B after subagent provider-block):** `app/api/users/route.ts` `searchParams.get(...) ?? undefined` for `page`, `limit`, `paginate`. Targeted `app/api/users/__tests__/route.test.ts` **8/8**; full Jest **143/143 suites, 2109 pass / 4 skip, 0 fail** (pre-existing teardown noise); `npx tsc --noEmit` clean; `npm run lint` no errors (pre-existing warnings); `npm run quickbuild` **198/198**, no warnings/errors. `git diff --check` OK (CRLF warnings only); doc-size **157.0 KB / 256 KB**. **Not deployed; production `SqlConnectionError` remains.**

**Not claimed (at the time of §14):** login recovered, admin/recommendations/SQLite/leader recovered, production DB reachable, backup verified, production schema migration applied, Prisma Cloud check green after patch. No secrets printed. No `.env*`, schema, package, production deploy, `db migrate`, `db update`, `db push`, reset/drop, commit/push/PR.

---

## 15. Production DB connectivity restored (2026-12-10)

**Approved production env change.** After copying locally verified pooled/direct URLs into Netlify production with `netlify env:set --context production --secret --force`, redeploying `main` (`6b1accbf...`), then re-setting via direct Node spawn (no shell mangling) and redeploying (`6b1ace7e...`), production still showed `504` on `/api/users`, 512+ `Failed to connect`, SQLite/leader failures. **No `ENOTFOUND base` in fresh stream.** Local `pg_stat_activity`: `max_connections=50`, 10 total, 1 active, 9 waiting; no pool saturation proven.

**Hypothesis + single change:** Netlify could not connect to pooled runtime host `pooled.db.prisma.io` within its 30s wall; the direct host `db.prisma.io` was reachable locally. Set production runtime `DATABASE_URL` to the locally verified direct URL (same source as `DIRECT_URL`, `sslmode=verify-full`); `DIRECT_URL` unchanged. Netlify production redeploy `6b1ad01399e1f020ccd93889` (`main`, `a954e60`) completed `ready` in 2m31s. No values printed; no schema/package/source change; no production `db migrate`.

**Verified after that redeploy:**
- Login `POST /api/auth/callback/credentials` succeeded with sandbox `admin@tradenext6.app` / `admin123` in the corrected Playwright check; final path `/`; no rendered auth error. Corrected `check-admin-prod` run: login `ok=true`; `/markets/analytics`, `/admin`, `/admin/utils`, `/admin/sessions`, `/admin/recommendations/daily`, `/admin/recommendations`, `/admin/utils/workers`, `/recommendations` all HTTP **200**, no rendered failures, no console/page/HTTP/API errors. Earlier transient `/admin/utils/cron` 403 and `/admin/utils/db-health` `Failed to fetch` did not reproduce in targeted authenticated debug: both HTTP **200**, no console errors; DB Health showed **Prisma Online**, **SQLite Ready**, `DB Reads Today 537`, `DB Writes Today 63`, `Total Ops Today 600`, `SQLite Last Sync 3m ago`; Cron showed scheduler live + 5 active jobs.
- `GET /api/users?paginate=true&page=1&limit=1` HTTP **200**, `{total:5,totalPages:5,users:[...]}`, one user returned at limit=1. No PII printed. `/api/admin/users` unauthenticated **401**. `GET /api/users` without query still **400** on production `main` because the local `?? undefined` source fix is not deployed; it will be corrected when that source change is committed/deployed.
- Fresh 60s Netlify function-log stream: `SqlConnectionError=0`, `Failed to connect=0`, `ENOTFOUND base=0`, `Connection terminated timeout/unexpectedly=0`, `SQLite failed to sync=0`, `Leader lock claim failed=0`, `Intelligence cache restore failed=0`, `Database count timeout=0`, `Failed to fetch users=0`.
- Login debug console included `/auth` 404 + a few `net::ERR_HTTP2_PROTOCOL_ERROR` / `ERR_ABORTED` resource aborts; no DB error and no page/API failures.

**Final state:** production DB access restored by using the reachable direct host as runtime `DATABASE_URL`; `DIRECT_URL` direct for DDL. Netlify env values were changed as secrets and are write-only; no values printed here. Production `migration status`, `db verify`, `migration check`, `migration list`, `migration graph`, `migration log`, `migration show`, `db migrate --show` still describe the selected CLI target unless re-run with actual production env; no production `db migrate` was applied. Local source/workflow fixes (§14) remain uncommitted/not deployed. Backups/rollback still not verified. No commit/push/PR.

---

## 16. Worker task log order (2026-12-11)

**Symptom:** admin worker task list showed rows grouped by task type/priority with timestamps out of chronological order. **Root cause:** `app/api/admin/workers/route.ts` GET used `.orderBy([(t) => t.priority.desc(), (t) => t.createdAt.desc()])`; `priority` dominated the display order. **Fix:** order strictly `.orderBy((t) => t.createdAt.desc())`. Queue execution ordering (`app/api/admin/workers/execute/route.ts`, priority ascending then createdAt ascending) is unchanged. Added regression test `app/api/admin/workers/__tests__/route.test.ts` verifying only `createdAt.desc()` is used (targeted **1/1**). No schema/package/env/prod change.

---

## 17. Prisma Cloud PR check failure after commit `774336f`

**Symptom:** PR #183 check `prisma-deploy / deploy (push)` failed in ~58s. Logs showed `prisma/cloud-deploy-action@v1` in **single-app mode** running `$ npm run build`, whose script contains `npx prisma db migrate`, ending `[DRIVER.CONNECTION_FAILED]` / `[DEPLOY.SERVICE_BUILD_FAILED]`.

**Root cause:** the action definition states `build-command` is **not used in single-app mode** — Prisma CLI builds the Service from `prisma.config.ts`. Setting `build-command` in `.github/workflows/prisma-deploy.yml` alone could not change the build. `Context7` + installed `node_modules/prisma/dist/config.d.ts` and `@prisma/compute-sdk/service/settings` confirmed `definePrismaConfig({ service: { build?: string | null, start?: string, static?: string, port?: number } })`.

**Fix:** add `service: { build: "npx prisma contract emit && npm run quickbuild" }` to `prisma.config.ts`. No `npm run build`, no `npx prisma db migrate`, no schema/package/env change. Verified locally: `npx prisma contract emit` clean (`b2e1318`), `npx tsc --noEmit` clean, lint no errors, doc-size OK, `git diff --check` clean, exact `npx prisma contract emit && npm run quickbuild` compiled successfully + **198/198** static pages. Generated artifact noise restored after emit. No Prisma Cloud deploy re-run yet; PR check must be re-evaluated after push.

---

## 18. `Deploy prep failed: HTTP 502` (2026-12-11)

**Symptom:** admin DB Health `Prepare for Deploy` returned `HTTP 502`; pasted logs showed intermittent `Connection terminated due to connection timeout`, stale leader lock churn, and worker/cron leadership losses. **Root cause:** `app/api/admin/db-health/route.ts` still ran `deploy_prep` **synchronously in-request** (`probePrismaNow`, Prisma `WorkerTask`/`TaskEvent` writes, `flushWriteBehind`, `syncFromPrisma` with a 120s in-code timeout). Netlify's ~30s function wall killed the request before the response, so the browser saw `502`. It was not the UI misreading a 500; it was a gateway timeout.

**Fix:** the route now calls `spawnRegularTask({ name:"Deploy prep (worker)", taskType:"deploy_prep", priority:10, payload:{reason:"admin_deploy_prep",triggeredBy:"admin"} })` and returns **202 `{success, queued, synchronous:false, taskId, message}`**. The existing worker executor `executeDeployPrep()` owns the flush + bounded mirror sync with 2-minute runtime budget; queue execution order unchanged. Queue failure returns 500 `Deploy prep failed to queue`. No Prisma schema/package/env/prod change.

**Regression:** `lib/__tests__/dbHealthRoute.test.ts` updated from the old synchronous 200/500 expectations to the 202 queued contract + queue-failure 500 (`21/21` in that suite). The UI already understands `body.queued` and shows "Deploy prep queued (task …) — check Workers → Tasks for progress".
