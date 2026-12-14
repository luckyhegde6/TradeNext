# v3.64.0 (draft) — Prisma-8 + harness final docs sweep

Branch `feature/prisma-8-upgrade`. Spec 44 in progress. **No tested claim. No API/schema/package/env/prod change. No merge/deploy. No auto git. No `.env*`. No secrets.** This draft records a documentation reconciliation; it does **not** assert a completed Prisma-8 migration or full verification. `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, `npx prisma contract emit`, `prisma db verify`, `prisma migration plan`, `prisma db migrate`, Playwright were **not run in this doc pass**.

## Summary

TradeNext remains **hybrid, not pure Prisma 8** on branch `feature/prisma-8-upgrade` (Spec 44 in progress). This draft is a documentation sweep reconciling facts to the actual repo; not a new app version bump in code, not a production cutover.

## ORM / Prisma state (evidence; not tested here)

- **CLI**: `prisma@^8.0.0-rc.34`. **Runtime package**: `@prisma/orm-postgres@^8.0.0-rc.24`. **Prisma 7 retained**: `@prisma/client@^7.10.1`, `@prisma/adapter-pg@^7.10.1`, `@prisma/extension-accelerate@^3.0.1`, `@prisma/instrumentation@^7.10.1`. No package removal; no `prisma generate`; no `prisma migrate deploy`. TypeScript `5.9.3`. Next.js `16`. (Verify `node_modules` before trusting; `package.json` read.)
- **Contract**: native Prisma-8 PSL `prisma/contract.prisma`; `prisma.config.ts` `definePrismaConfig` + `@prisma/orm-postgres/config` `ormConfig`, `contract: 'prisma/contract.prisma'`, `db.connection=DIRECT_URL || getDatabaseUrl()` (`getDatabaseUrl=USE_REMOTE_DB=true ? DATABASE_REMOTE||ACCELERATE_URL||local : DATABASE_URL||local`; DDL requires direct non-pooled URLs), `migrations.dir='prisma/migrations'`, `output='prisma/generated'`. Prisma-7 `prisma/schema.prisma` retained for Prisma-7 runtime; emitted `prisma/generated/contract.json` + `contract.d.ts`; not hand-edited. **No `prisma generate`.**
- **Migrations**: legacy Prisma-7 `prisma/migrations/*` `migration.sql` + `migration_lock.toml`; Prisma-8 `prisma/migrations/app/*` (`20261205T1927_baseline`, `refs/db.json`) + `prisma/migrations/snapshots/9377d9db…6d16`. `npm run build` `npx prisma contract emit && npx prisma db migrate && …`; `postinstall` `npx prisma contract emit`. **No `prisma db migrate` on Netlify** (P1001); no `prisma db update` prod; no reset/drop; no `prisma validate`; no `prisma migrate dev`/`migrate deploy`; no `prisma db push` (use `prisma db update` non-prod / `prisma migration plan`+`prisma db migrate`). `prisma studio` → `npx prisma@7.10.1 studio`. Not run by doc-writer; not verified. Production cutover separate explicit approval; `DATABASE_URL`+`DIRECT_URL` direct non-pooled; backup; rollback.
- **Runtime**: transitional **dual** `lib/prisma.ts`. Default `prisma`/`db` = Prisma 7 `@prisma/client` + `PrismaPg`/`withAccelerate` + `$extends({query:{$allOperations}})`, transitional. `prisma8`/`db8` = Prisma 8 core `@prisma/orm-postgres/runtime` `postgres({contract, pg, middleware, log})` + `contractFromJson<Contract>` from `prisma/generated/contract.json`; `SqlMiddleware`; `globalThis` singleton; Accelerate/`prisma://` rejected for db8; `db8.close()`; caller-owned pg Pool; shared `lib/db-guard.ts`. `db8.orm.public.<Model>`, `db8.transaction`, `db8.query`, `db8.execute`, `db8.raw.sql`, `db8.runtime().connection().query`. `prisma` not mixed with `db8` in one function. **Not pure Prisma 8; no dual-runtime removal; no `$allOperations`-parity full claim; no OTel parity; no Accelerate parity.**
- **Cross-cutting preserved**: `lib/db-guard.ts` shared `dbOpsCounter`, IST day, `createMany`=1 op, `DB_WRITE_BUDGET`, plan-limit breaker `P6003`/`hold on your account`/`planLimitReached` + `PlanLimitOpenError`, per-query timeout `PRISMA_QUERY_TIMEOUT_MS` (pg `statement_timeout`+`query_timeout`; can't abort in-flight), `isDbUnavailableError`, `classifyDbError`, `recordDbError`, benign unique `P2002`→`23505`, `isBenignUniqueConflict`, `PRISMA_QUERY_LOG`, `observeDbSuccess`, `observeDbError`, `guardPool`, `guardQueryable`, `prisma8UrlRejection`, `resolveDatabaseUrl`, `resolveQueryTimeoutMs`, `shouldRejectWriteOperation`, `tallyDbOperation`, `WRITE_BUDGET_CONFIG`. `lib/db-utils.ts` Prisma-8 dotted `DRIVER.*`/`BUDGET.TIME_EXCEEDED`, `SqlQueryError.sqlState`, `P6003`. **P6003 has no Prisma-8 equivalent; message predicates kept.** P2002 (Prisma 7) + PostgreSQL `23505` (Prisma 8) are both treated as benign unique conflicts via `isBenignUniqueConflict`; **no error rewrite.** `P2021`/`P2025` are **not** remapped in `lib/db-utils.ts`/`lib/db-guard.ts` (`P2021→42P01`, `P2025→null` are not implemented in the shared guard; SQLite/app routes handle specifics where used). **Not full parity; not tested.**
- **Prisma 8 query/raw**: `db8.orm.public.<Model>.first/where/select/include/orderBy/limit/offset/all/aggregate/create/update/upsert(conflictOn)/delete/deleteAndCount/updateAndCount/createAll`; `where(callback field proxy .gte/.lte/.in)`; `distinctOn`. Raw `db8.query(db8.raw.sql…returnsRow(codec).build())`, `db8.execute(…affectedCount().build())`, `returnsRow`, codec ids `pg/int4@1`,`pg/text@1`, no `$N` binding; dynamic `db8.runtime().connection().query(sql, params)`. No `$queryRawUnsafe`. `lib/db-raw.ts`. **Raw-lane write-budget exemption; no tested claim.**
- **Types**: `lib/json-types.ts` `JsonValue`, `InputJsonValue`; generated `Models` from `prisma/generated/contract`; `Models.public_<Model>`; `@prisma/orm-postgres/orm-client`; `Prisma.*`→P8 types pending; no `any` added. `lib/services/intelligence/cache.ts` `Prisma.InputJsonValue` removed.
- **Decimal→string**: Prisma 8 returns `Decimal` as string; `Number(...)` equivalent; audit `.toNumber()`, Decimal arithmetic, `Decimal.isDecimal`, `new Decimal`. No full audit; not tested.
- **OTel**: `lib/otel.ts`; `@prisma/instrumentation` removal in `lib/prisma.ts` Prisma-8 path per repo; `@prisma/instrumentation@7.10.1` package retained; **no OTel parity claimed.** Not verified here.
- **SQLite mirror**: `lib/sqlite.ts` sql.js separate; `_sync_outbox`,`wb_*`,`_backup_meta`,`mirrorBackup`,`enqueueWriteBehind`,`isDbWriteBudgetExceeded`,`runInChunks`; `lib/sqlitePushSinks.ts`; `analysisMode`; **not Prisma 8; unaffected; not re-verified.**
- **`lib/sqlite.ts`**: `dbOpsCounter`,`dbErrorCounts`,`getIstDayKey` re-exported; `P2021` tolerance. Not tested.
- **`lib/db-raw.ts`** NEW; `lib/db-guard.ts` NEW; `lib/json-types.ts` NEW; `lib/db-raw` raw lane; no schema change; no package change. (Evidence: `git status`.) Not tested.

## Partial call-site migration (Phase 3; not full; not tested in this pass)

Per `.agents/docs/prisma-8-call-site-migration.md`, `.agents/master-todo.md` (`## Prisma 7→8 leftover migration board`, `## Stream prisma8-architect`, `## Stream prisma8-runtime`, append-only streams). `prisma.<model>`→`db8.orm.public.<Model>`. Migrated/piloted includes `lib/services/syncedDataService.ts`, `lib/services/intelligence/cache.ts`, `lib/services/accelerateProbe.ts`, `lib/services/dividendCalendarService.ts`, `lib/services/leader.ts`, `lib/services/historicalPriceSyncService.ts`, `lib/services/chartinkScreenerService.ts`, `lib/services/alertService.ts`, `lib/index-service.ts`, `lib/services/intelligence/cache.ts`. Remaining Prisma-7 call sites, raw, `$transaction`, `withAccelerate*`, direct `@prisma/client`, `prisma/seed.ts`, scripts, Jest mocks, `null→HOLD`, `runInChunks`, `createMany`, `upsert`, `backtestDataService`, `market-cache`, `stock-service`, `sqlite`, `sqlitePushSinks`, SQLite mirror, `app/api`, recommendations/swing/AI intelligence, `PrismaPg`, `new PrismaClient`, `next.config.ts`, `next` externals, `prisma:studio`, `prisma@7.10.1`, `prisma generate` stale docs, `P6003/P2002/P2021/P2025/P1001`, `P3005`, `CLI.V7_COMMAND`, `MIGRATION.*`, `CONTRACT.*`, `DRIVER.*`, `BUDGET.TIME_EXCEEDED`, `Decimal`, `JsonValue`, etc. **Not full parity; not pure Prisma 8; not all tests green; not production.**

## Harness / orchestration / memory

- Canonical `.agents/orchestration-loop.md`; `.agents/master-todo.md` append-only `## Stream <id>`, orchestrator serialized, no shared-file parallel, no nested, no `experimental.subagent_depth`, no auto git, no `.env*`, no package/schema/env/prod, no sensitive, closed `provider-blocked|timeout|stalled|error|completed`, timeout before dispatch, max 1 retry transient, no retry `provider-blocked`, Tier A/B, no tested claim unless run.
- `unified-memory` reconciliation: `.agents`, `.agents/session-todos`, `.agents/handoffs`, `.agents/sessions`, `agent-memory.md`, `Lessons.md`, `.agents/master-todo.md`, existing `memory` MCP; **no ECC Memory Vault unless existing** (`.ecc/memory` not created); no secrets; no auto git; no nested.
- `.agents/rules/opencode-config-integrity.md`; `.opencode/opencode.json` single-writer, no raw control chars, re-`JSON.parse`, duplicate key check, `opencode debug config`, `opencode mcp list`, `opencode debug agents`, `opencode reload`, `question`, no `.opencode/skills`, no `experimental.subagent_depth`, no nested. `.agents/skills` canonical.
- `.agents/CHANGELOG.md` + this `.agents/changelog/versions-v3.64.md`. `AGENTS.md` v3.64.0 (draft) + `docs/designDoc/ph44-prisma-8-upgrade-design.md`. `TODO.md`, `Primer.md`, `agent-memory.md`, `Lessons.md`, `.agents/session-todos.md`, `HANDOFF.md`, `.agents/handoffs/active/latest.md`, `.agents/master-todo.md`. **Swagger/OpenAPI unchanged** (no API route change). No `.opencode/skills`. No `experimental.subagent_depth`. No auto git. **Not tested.**

## Feature plan

`docs/designDoc/ph44-prisma-8-upgrade-design.md` + `.agents/specs/44-prisma-8-upgrade.md` + `.agents/plans/44-prisma-8-upgrade.md`.

## Doc-writer verification corrections (not tested)

- Verified actual `package.json`, `prisma.config.ts`, `lib/prisma.ts`, `lib/db-guard.ts`, `lib/db-raw.ts`, `lib/db-utils.ts`, `lib/json-types.ts`. Corrected `@prisma/extension-accelerate` `^3.0.1`; Prisma-8 CLI `prisma@^8.0.0-rc.34`; `contract`, not `prisma7Schema`; `db8.orm.public.<Model>`, `db8.raw`, `db8.close()`; `P2021`/`P2025` not remapped in `lib/db-utils.ts`/`lib/db-guard.ts`; `P2021→42P01`/`P2025→null` not implemented in shared guard; P2002 + PostgreSQL `23505` both benign unique via `isBenignUniqueConflict`, no error rewrite; `lib/prisma.ts` public exports corrected; `getMigrationUrl` actual `DIRECT_URL || getDatabaseUrl()`. No code/API/schema/package/env/prod; no `.env*`; no tested claim.
## Not done / gated

- Full pure Prisma 8; remove Prisma 7 packages; no production cutover; no `prisma db migrate` on Netlify; no prod DB; no `.env*`; no `DATABASE_URL`/`DIRECT_URL` read; no `prisma db update` prod; no reset/drop; no `prisma contract emit`/`db sign`/`migration plan`/`db migrate`/`db verify` re-run in this doc pass; no tested full matrix; no package change; no schema change; no API/UI change; no commit/push/PR/merge/deploy; no auto git; no `experimental.subagent_depth`. Claims in `.agents/docs/prisma-8-upgrade.md` §11 / `.agents/master-todo.md` streams are not re-verified by this doc-writer pass.

## v3.64.4 (draft) — plug-and-play AI provider (Spec/Plan 48) (2026-12-08)

- **Config:** `AI_PROVIDER` preset (`openrouter` default; `gemini`, `groq`, `cerebras`, `mistral`, `together`, `huggingface`, `ollama`, `custom`), `AI_BASE_URL` override (validated absolute http(s), trailing slash stripped), `AI_API_KEY` falling back to `OPENROUTERKEY`/`OPENROUTER_API_KEY`. `resolveAiProvider/BaseUrl/ApiKey/Endpoint` in `lib/services/ai/config.ts`; unknown provider or invalid URL falls back to OpenRouter with a warning; never throws.
- **Request shaping:** `lib/services/ai/llm-provider.ts` and `connectionTestService.ts` call the resolved endpoint and send OpenRouter-only fields (`session_id`, `reasoning`, `openrouter:*` server tools, response-healing plugin, `HTTP-Referer`/`X-Title`) only when the provider is `openrouter`. `jsonMode` (standard `response_format`) stays for all providers.
- **Fallback chain:** `modelChain.ts` keeps the OpenRouter fallback list only for OpenRouter; other providers use the primary model or an explicit `AI_FALLBACK_MODELS` CSV (never an OpenRouter id on another provider).
- **Admin AI page/API:** shows active provider, endpoint and a masked key.
- **Tests:** NEW `lib/__tests__/aiProviderEndpoint.test.ts` (presets, override precedence, invalid URL, key precedence, unknown provider, custom, Ollama empty key, chain scoping); `aiConnectionTestService.test.ts` mock updated.
- **Verified:** `npx tsc --noEmit` clean · Jest **141/141 (2092 pass / 4 skip)** · lint **0 errors / 89 warnings** · quickbuild **198/198**. Default behavior unchanged; env values are user-set (no Netlify env change by the agent).

## v3.64.3 (draft) — durable serverless worker/cron + swing auto-generation (2026-12-07)

Branch `feature/prisma-8-upgrade`. Local build verified; **deploy is user-controlled**.

- **Production diagnosis (read-only, user-approved, via Prisma-Remote MCP):** every system cron row is active but system tasks are reaped with "pending past 60 min without being claimed" (the in-process daemon does not survive Netlify suspension). Last successful performance check 2026-11-30T17:26Z; 1635 active trackers with `lastCheckedAt` ≤ 2026-12-04; last swing job 2026-09-07; outbound telegram: 5 rows ever (newest failed 2026-12-04); `google_sheets_config` has **no row** (sync not configured).
- **Durable execution restored** (Spec 42 chain, removed in v3.60.0): `netlify/functions/worker-dispatch.mjs` (scheduled `*/5 * * * *`, fixed envelope, sanitized response) → `netlify/functions/worker-runner-background.mts` (POST-only, constant-time bearer `WORKER_DISPATCH_SECRET`, 4 KB cap, strict zod envelope, 13-minute budget) → `lib/services/worker/netlify-runner.ts` runner (Prisma 8 port: shared lease, cron tick, one atomic pending→running claim, conservative per-task-type budget, deferral). `netlify/functions/package.json` restored.
- **`WORKER_DISPATCH_SECRET`** set in Netlify env (functions scope, secret; generated in place, never printed).
- **Function size:** `worker-runner-background.zip` was **608 MB** (NFT traced the whole repo via `lib/sqlite.ts` wasm probes and logs dirs). `[functions."worker-runner-background"] included_files = ["!.next/**","!logs/**","!worker_logs/**","!.env","!**/*.map"]` → **38 MB**; all 4 functions < 250 MB.
- **Swing auto-generation** (user decision: run automatically): `isSwingAutoDue(now, latestJobCreatedAt)` (weekday, ≥16:00 IST, no job created today) + `autoGenerateSwingAnalysis()` (in-flight guard, 30-min retry backoff, calls `getSwingRecommendations({ forceRefresh: true, analyze: true })`), wired into the daemon resync tick; 5 new tests.
- **Verified:** `npx tsc --noEmit` clean · Jest **140/140 (2081 pass / 4 skip)** · lint **0 errors / 90 warnings** · Netlify functions bundling OK (known Windows-only edge bundling failure remains). Production cutover not done; deploy is user-only.

## v3.64.2 (draft) — full Prisma 8 cutover (2026-12-07)

Branch `feature/prisma-8-upgrade`. Local only. **No production cutover, no deploy.** Prisma 7 packages removed.

- **Single runtime** `lib/prisma.ts`: `prisma` / `db` / default = `db8`; removed `@prisma/client`, `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation` (11 packages uninstalled, lockfile updated); `withAccelerateCache` stays a pass-through; `getPrisma8Pool()` for dynamic SQL.
- **All call sites ported** to `db8.orm.public.<Model>` (fluent `where/first/all/create/createAll/update/updateAll/updateAndCount/upsert/delete/deleteAll/aggregate/groupBy/transaction/include/select/orderBy/limit/offset`): app/api routes, server components (`app/contact`, `app/posts/[id]`), lib services, alerts, auth, market-cache, rate-limit, index-service, stock-service, `lib/sqlite.ts` mirror + `lib/sqlitePushSinks.ts`, scripts, `prisma/seed.ts`.
- **Helpers/scripts**: `scripts/*.cjs` (reset-passwords, add-token-version) converted to `.ts` so they import the shared runtime; `scripts/close-db.ts` calls `db8.close()` then `pool.end()` (caller-owned pool keeps Node alive otherwise).
- **Removed**: `__mocks__/@prisma/client.js` + its jest mapping, Prisma-7 entries in `next.config.ts` externals, `prisma:studio` script (`prisma@7.10.1 studio`; Prisma 8 CLI has no studio), `prisma.seed` block (Prisma 8 has no `db seed`); added `npm run seed`.
- **Test mocks** migrated to the P8 surface (`lib/__tests__/helpers/prisma8Mock.ts` + per-suite mocks).
- **Verified locally (Docker PG16.16)**: contract `b2e1318e…`, `prisma db verify` pass, `prisma migration status` up to date, `npm run seed` completes, `npx tsc --noEmit` clean, Jest **139/139 suites (2066 pass / 4 skip)**, lint **0 errors / 89 warnings**, quickbuild **198/198**.
- Lessons 188–189. No git auto ops beyond the requested commit.
- **Follow-up fix:** `prisma/seed.ts` uses `scripts/close-db.ts` (close runtime + end the caller-owned pg pool). Without `pool.end()` the seed printed "Seeding completed!" and then hung until the Playwright CI job's 60-minute timeout (observed in run 47720923979).
- **Follow-up fix 2:** the guarded pg pool is cached on `globalThis` beside the client (`globalForPrisma.prisma8Pool`). A dev-server hot reload reused the cached client but reset the module-level pool to `null`, so `dynamicRawQuery` threw "Prisma 8 pg pool is not available" (seen in Playwright run 47728781617 on Recommendations pages).

## v3.64.1 (draft) — local Prisma-8 DB verification + runtime fixes (2026-12-06)

Branch `feature/prisma-8-upgrade`. **Local Docker only; not production; no commit/push/PR/deploy.**

- **Local Docker**: `docker-compose.yml` `timescale/timescaledb:latest-pg14` → `latest-pg16` (Prisma-8 RC requires PostgreSQL 15+ capabilities; PG14 provides none → `MIGRATION.DATABASE_CAPABILITIES_NOT_PROVIDED` on `db sign`). Volume wiped (`docker compose down -v`) and recreated clean.
- **Config**: `prisma.config.ts` `requiredCapabilities: [...postgres16, ...postgresDriver]` (PG15–18 provide identical capability lists; `postgresDriver` adds `conn.interactiveTransactions`).
- **Contract**: re-emitted; storageHash `b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c`, executionHash `6fa2770b…`, profileHash `acce1918…`.
- **Schema apply**: `prisma db update --db <local>` (clean DB, 85 tables) → `prisma db verify` **pass** (signature + schema) → `db sign` advanced the `db` ref to `b2e1318`.
- **Migration graph**: old-RC baseline `20261205T1927_baseline` (∅→`9377d9d`) + `snapshots/9377d9d…` recomputed to `b2e1318` under the new hasher → `MIGRATION.CONTRACT_SNAPSHOT_CONTENT_MISMATCH`. Backed up and deleted `prisma/migrations/app` + `snapshots`, regenerated via `prisma migration plan --name baseline-prisma8` → `20261206T1941_baseline_prisma8` (∅→`b2e1318`, 322 ops); `prisma migration status` **✔ Up to date**.
- **Runtime bug fixed**: `dynamicRawQuery` (`lib/db-raw.ts`) called `db8.runtime().connection().query(sql, params)`; the connection only accepts encoded plans (`'sql' in plan` → throws for a string; a bare `{sql,params}` plan hangs). It now uses the guarded pg pool via new `getPrisma8Pool()` export in `lib/prisma.ts` (`pool.query(sql, values)`: `$n` placeholders, Date/null/BigInt bind natively, guard observes success/error). `lib/__tests__/db-raw.test.ts` updated (3 dynamic tests).
- **Local DB seeded** (`npx tsx prisma/seed.ts`): admin/demo users + portfolios, symbols, deals, 1960 corporate actions.
- **Evidence**: 29/29 runtime ops on local Docker PG16.16 (Prisma-8 ORM create/createAll/first/where/orderBy/limit/update/updateAll/upsert/aggregate/filtered aggregate/transaction/raw query/raw execute/dynamic raw/delete/deleteAll + Prisma-7 createMany/findUnique/findMany/update/updateMany/upsert/aggregate/groupBy/`$transaction`/`$queryRaw`/`$executeRaw`/deleteMany); `npx tsc --noEmit` clean; `npm run test` **138/138 suites, 2046 pass, 4 skip**; `npm run lint` **0 errors / 89 warnings**; `npm run quickbuild` **198/198**. Lesson 188.
- **Correction to v3.64.0 line above**: "dynamic `db8.runtime().connection().query(sql, params)`" is wrong; dynamic SQL runs on the guarded pg pool (`dynamicRawQuery` in `lib/db-raw.ts`).

## v3.64.8 (draft) — Prisma-8 daily-price flush + retry-safe cache (2026-12-09)

Branch `feature/issue-138-sheets-reconciliation`. **No schema / API / package / env / production change. No auto git. No production checks.** Implementation + verification recorded.

### Root cause

- `lib/services/priceCache.ts` `flushDailyPricesToDb` called removed Prisma-7 `(prisma as any).$executeRawUnsafe`. The `as any` hid the type error, but Prisma-8 has no such runtime method; **every chunk failed before DB**. Existing typecheck/build does not prove a removed ORM API exists at runtime.
- Unconditional `state.prices.clear()` at flush end + day reset discarded failed records and concurrently re-cached replacements. Cache loss was not limited to a rejected chunk.
- Failed chunks previously retained in the error handler were then removed by the unconditional clear at flush end; no retry cache survived.

### Fix

- `lib/db-raw.ts` NEW `dynamicRawExecute(sql: string, values: readonly unknown[] = []): Promise<number>`.
  - Existing guarded `getPrisma8Pool()`; **requires pool** (`Prisma 8 pg pool is not available for dynamic raw SQL`).
  - `pool.query(sql, values as unknown[])`, `$n`, separate bound params; generated values are not interpolated.
  - Returns `result.rowCount ?? 0`; **query errors propagate**; no new package.
- `priceCache` uses `await dynamicRawExecute(sql, params)`.
  - Keep generated `INSERT INTO daily_prices (ticker, "tradeDate", open, high, low, close, volume) VALUES ... ON CONFLICT (ticker,"tradeDate") DO UPDATE SET open=EXCLUDED.open, high=EXCLUDED.high, low=EXCLUDED.low, close=EXCLUDED.close, volume=EXCLUDED.volume`.
  - `CHUNK=200`; `written += chunk.length`; `errors += chunk.length`; `{ rows: written, errors }` return + `written`/`errors` accounting unchanged. `written` means **chunks accepted by DB**, not `rowCount`; actual PostgreSQL `rowCount` not separately verified.
  - Per-chunk delete only after `dynamicRawExecute` resolves; `if (state.prices.get(rec.ticker) === rec) state.prices.delete(rec.ticker)`. Failed chunks stay cached; concurrently re-cached replacement `rec` is not removed; no `state.prices.clear()`.
- Callers unchanged / no contract change: `priceSyncService` (`cacheDailyPrice` source), scheduled `startDailyPriceFlushTimer`, admin `POST /api/admin/db-health` `flush_prices`. `priceCache` previously failed anyway.

### Regression coverage

- `lib/__tests__/db-raw.test.ts`: `dynamicRawExecute` success + separate bound params + `$n`, query failure, `rowCount`, `null`, pool required.
- NEW `lib/__tests__/priceCache.test.ts`: generated `INSERT` + `ON CONFLICT`, success, retained failed chunk + retry, multi-chunk partial success, concurrent replacement, day reset, failed chunks not cleared. No real PostgreSQL insert/update verification.

### Verification

- Targeted **15/15**.
- Full Jest **142/142; 2101 passed / 4 skipped**.
- `npx tsc --noEmit` clean.
- `npm run lint` success; **pre-existing warnings; no errors**.
- `npm run quickbuild` **198/198**.
- Docs-only checks for this pass run separately (`git diff --check`, `node scripts/dev-checks/check-doc-sizes.mjs`, `git status --short`); no code tests re-run.

### Separate production blocker — `SqlConnectionError` (not fixed)

Pasted **2026-12-09 production window**, two instances. Current production log analyzed; **production DB not checked or fixed**.

- `SqlConnectionError` `Failed to connect to upstream database...`.
- `SQLite: failed to sync <table>`; `SQLite sync complete totalRows=0`.
- `Leader lock claim failed`; `Intelligence cache restore failed`.
- `SQLite mirror snapshot restored`; `SQLite backup initialized`.
- `Daily price flush timer started`; `SqlConnectionError`, `totalRows=0`, `Daily price flush` don't prove `daily_prices` failure cause until DB reads recover.
- Page/DB-wide outage can't be fixed by replacing `$executeRawUnsafe`.
- Check Prisma pooler reachability + `max_connections`, pool saturation, plan limits, instance churn, DB `SqlConnectionError`.
- `.agents/specs/40-sqlite-sync-startup-amplification.md` covers per-instance restore/upload + leader churn + possible `state.prices.clear` concern; only raw call + cache retention in `priceCache` changed, **Spec40 not done**.
- Conditional snapshot upload at `lib/sqlite.ts:2501-2504`, **not fixed**.
- Separate SSL warning recommends `sslmode=verify-full` vs `uselibpqcompat=true&sslmode=require`; **not changed**.

### Files

Code/tests (pre-existing implementation, not edited by this doc pass): `lib/db-raw.ts`, `lib/services/priceCache.ts`, `lib/__tests__/db-raw.test.ts`, `lib/__tests__/priceCache.test.ts`. Docs updated: `AGENTS.md`, `.agents/CHANGELOG.md`, this file, `Primer.md`, `agent-memory.md`, `Lessons.md`, `.agents/session-todos.md`, `HANDOFF.md`. **No Swagger/OpenAPI** (no API shape change); `.agents/handoffs/active/latest.md` intentionally untouched (orchestrator appends `## Subagent Status` + `## Handoff Summary`). Stale `$executeRawUnsafe` in the v3.64.0 currently-remaining list corrected. Historical entries not rewritten.

## v3.64.9 (draft) — Prisma-8 `User` + production migration verification learnings (2026-12-10)

- 2026-12-11: worker task list ordered by `createdAt.desc()`; Prisma Cloud single-app build moved to `prisma.config.ts service.build`; `deploy_prep` enqueued as durable worker task (202 + taskId) to eliminate Netlify 502. Canonical detail `.agents/docs/prisma-8-prod-migration.md` §16–§18.

**Learnings + two verified repo fixes.** Initially docs-only + repo memory; later added `app/api/users/route.ts` `searchParams.get(...) ?? undefined` (+ targeted 8/8, full Jest 143/143) and `.github/workflows/prisma-deploy.yml` with `build-command: npx prisma contract emit && npm run quickbuild` + v5 checkout/setup-node after Prisma Cloud run `48421618278` failed at `npx prisma db migrate` `[DRIVER.CONNECTION_FAILED]`. No schema/package/env/prod; no secrets/PII; no auto git; no nested; no `.env*`. Pre-existing working tree preserved. No source version bump.

### Primary doc

`.agents/docs/prisma-8-prod-migration.md` **§12 `User` + production migration verification learnings (2026-12-10)** + **§13 Latest restarted production logs — DB reachability still fails (2026-12-10)**. Existing §1–§11 + safe checklist + previous append history retained.

### Facts recorded

- Prisma-8 `prisma/contract.prisma`, emitted `prisma/generated`, `prisma/migrations`, no `@prisma/client`, no `prisma generate`, `npx prisma contract emit`.
- `prisma.config.ts` `definePrismaConfig`, `ormConfig`, `postgres16`, `postgresDriver`, `migrations.dir`, output, `getMigrationUrl DIRECT_URL || DATABASE_URL`.
- `DATABASE_URL`,`DIRECT_URL`, pooled `pooled.db.prisma.io`, direct `db.prisma.io`, `postgres`, `sslmode=verify-full`, production scope. `DATABASE_URL` runtime pooled; `DIRECT_URL` direct non-pooled.
- Currently selected read-only CLI `npx prisma contract emit`, `npx prisma migration check`, `npx prisma migration list`, `npx prisma migration graph`, `npx prisma migration log`, `npx prisma migration status`, `npx prisma migration show`, `npx prisma db verify`, `npx prisma db migrate --show`. `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`.
- `migration status` no pending + up to date; `@contract`,`@db`, `@empty`, `@contract`,`@db`, `@db` + `@contract`; `migration log`,`migration status`, `db sign`,`db migrate`. `migration log` no applied can mean `npx prisma db sign`, not `npx prisma db migrate`. `migration check`, `migration list`, `migration graph`. `migration check` `prisma/migrations/app`; `migration status` `prisma/migrations`.
- `migration log` reads `prisma.ledger`; `migration status` reads `prisma.signatures`. Legacy `_prisma_migrations`. Matching + no pending + `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`, `npx prisma db verify`, `npx prisma db migrate --show` doesn't prove runtime.
- Migration `20261206T1941_baseline_prisma8`, `∅ → b2e1318`, **322**; `storageHash=b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c`; `profileHash=acce1918cc027c4643d54a338c3244818bcb05a68c5bf3bee655dc1ed12e8310`.
- `public."User"`; no `users`. Fields `id`, `email`, `name`, `mobile`, `password`, `role`, `isVerified`, `verificationCode`, `verificationExpiry`, `verificationResendCount`, `isBlocked`, `telegramChatId`, `telegramVerified`, `currentSessionId`, `tokenVersion`, `createdAt`, `updatedAt`. Null/default/required + `User_pkey`, `User_email_key`, `User_id_seq`, relations + safe aggregates recorded in §12.
- Admin + join + approval + reject + `JoinRequest`, `PasswordResetRequest`, `UserSession`, `DEFAULT_PASSWORD`, `bcrypt`, `_count`, verification + telegram + session + profile + `app/api/users`, `app/api/users/profile`, `userService.createUser`.
- SQLite `user_session`, `server_log`, `wb_server_log`, `_sync_outbox`, `_backup_meta`; `sync_sqlite`, `push_to_prisma`, `deploy_prep`, `syncFromPrisma`, `pushSqliteToPrisma`. No `SqlConnectionError`, SQLite, leader, admin, recommendations, or login recovered.
- Secrets findings only: `prisma/seed.ts` `DATABASE_URL` prefix logging, join `DEFAULT_PASSWORD` + `defaultPassword`, `lib/prisma` `dbUrlPrefix`. No secret printed.

### Currently production + chronology

**Currently production Netlify** `tradenext6`, `https://tradenext6.netlify.app`, `main`, `a954e60`, `state=ready`, no build error. Production `DATABASE_URL`,`DIRECT_URL`, `sslmode=verify-full`, production scope.
- `GET /api/users?paginate=true&page=1&limit=1` currently `500 ENOTFOUND base`; `GET /api/users?paginate=true&page=1&limit=1` `500 getaddrinfo ENOTFOUND base`. `GET /api/users` no query `400 Invalid query parameters`. `GET /api/admin/users` unauthenticated `401`. `GET /api/users` query `page`,`limit`,`paginate`.
- `ENOTFOUND base` observed earlier; actual current value + production scope rechecked but not printed; latest restarted logs in §13 no `ENOTFOUND base`. Older `production DATABASE_URL host base` is chronology, not current assertion.
- Currently production `SqlConnectionError`. Latest restarted multi-instance logs: `SqlConnectionError`, `Failed to connect`, `Failed to connect to upstream database. Please contact Prisma support if the problem persists.`, per-table `SQLite failed to sync`, `SQLite totalRows=0`, `SQLite mirror snapshot restored`, `SQLite backup initialized`, `SQLite mirror snapshot uploaded`, `Leader lock claim failed`, `Leader watchdogs started`, `Intelligence cache restore failed`, `Daily price flush timer started`, `Degraded mode defaulting to auto`, `Database count query failed`, `Database count timeout`, `Failed to fetch NSE events`, `CallbackRouteError`, `Invalid email or password`.
- Login `POST /api/auth/callback/credentials`, `GET /api/auth/session`, `GET /api/auth/csrf`, `[cause]`, `[details]`, `provider=credentials`, `SqlConnectionError`, `Failed to connect`, `length`, `name`. Can't infer invalid password because DB query can't run.
- `P6003`, `P2002`, `P2021`, `CONTRACT.*`, `DRIVER.CONNECTION_FAILED`, `Connection terminated`, `max_connections`, `pg_stat_activity`, pooler reachability, pool saturation, plan limits, instance churn. No pool saturation proven.
- CLI checks not Netlify production; no `SqlConnectionError`, `SQLite`, `Leader`, admin, recommendations recovered.

### Recent local source checkpoint (not production unless separately verified)

`flushDailyPricesToDb`, `DailyPriceAccumulator`, `CHUNK=200`, removed `(prisma as any).$executeRawUnsafe`, `as any`. `dynamicRawExecute`, `getPrisma8Pool`, `pool.query`, `$n`, bound params, `rowCount ?? 0`. `INSERT INTO daily_prices ... ON CONFLICT (ticker,"tradeDate") DO UPDATE SET ...`. `daily_prices`, `ticker`,`tradeDate`,`open`,`high`,`low`,`close`,`volume`. `written`,`errors`, `written += chunk.length`, `errors += chunk.length`. `written`. Per successful chunk `state.prices.get(rec.ticker) === rec`; failed + concurrently re-cached retained; no `state.prices.clear()`. Callers `priceSyncService`, `cacheDailyPrice`, `startDailyPriceFlushTimer`, `POST /api/admin/db-health`, `flush_prices`. Local checks **15/15** + Jest + tsc + lint + quickbuild; production `SqlConnectionError` separate.

### Safe checklist + verification

Reference §9 + §12 + §13. Conditional `npx prisma migration plan`, `npx prisma db migrate`, `npx prisma db verify`, `npx prisma db sign`. Conditional `npx prisma migration plan --name <snake_slug>`. Forbidden `npx prisma db update`, `npx prisma db push`, `npx prisma migration reset`, `npx prisma migrate reset`, `npx prisma migrate dev`, `npx prisma migrate deploy`, `npx prisma db reset`, `DROP`.
- `npm run build` `npx prisma contract emit && npx prisma db migrate`. **Netlify** `npx prisma contract emit`, preserve-mirror, `npm run quickbuild`; no `npx prisma db migrate`.
- `npx tsc`, `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, Playwright; `npm run test`.
- `node scripts/dev-checks/check-doc-sizes.mjs`, `git diff --check`, `git diff`, `git status`, secrets scan. No `.opencode`. No `.ecc/memory`.
- **Files:** `.agents/docs/prisma-8-prod-migration.md`, `AGENTS.md`, `.agents/CHANGELOG.md`, `.agents/changelog/versions-v3.64.md`, `Primer.md`, `agent-memory.md`, `HANDOFF.md`, `Lessons.md`, `.agents/session-todos.md`, `TODO.md`, `.agents/handoffs/active/latest.md`, `.agents/master-todo.md`, `.agents/sessions/2026-12-10-a954e60c/decisions.md`, `.agents/sessions/2026-12-10-a954e60c/flow.md`.
- **Verification outputs + blockers + unverified:** recorded in handoff after commands run; doc-only; no tested claims beyond run + observed.

## v3.64.10 (draft) — serverless pg pool cap for `53300` connection exhaustion (2026-12-11)

Branch `fix/serverless-db-pool-cap`. No env/schema/package/prod change. Committed + pushed; PR **#184**; no merge/deploy.

### Root cause
Every Netlify lambda instance creates its own pg pools: `lib/prisma.ts` `Pool({max:5,min:1})` plus a second `lib/db/server.ts` `Pool({max:5})`. `instrumentation.ts` runs DB-touching boot work (3 leader watchdogs, intelligence cache restore, SQLite init/sync, DB health, contract-signature verification, ops persistence, write-behind flush, price flush) on **every** instance. Under ~30 concurrent cold-start instances, aggregate connections exceed the pooled endpoint's backend pool and the DB role's limit. `DATABASE_URL` is **already pooled**; `DIRECT_URL` is proper (only `prisma.config.ts` + one-off scripts use it); a pooled URL is not unlimited. Production errors: `53300 too many connections for role "prisma_migration"`, `remaining connection slots are reserved for roles with the SUPERUSER attribute`, `InitPostgres`, `SqlConnectionError`, `CONTRACT.SIGNATURE_READ_FAILED`, per-table `SQLite: failed to sync`, leader fail-closed/fail-open, partial mirror (`totalRows=2343` vs `3117`), user-facing API empties. Separate already-noted failures (not this fix): `Chartink 419` → TV fallback; Prisma Cloud `HostedStateBootstrapError`. **Prisma Cloud check remedy (user):** skip check; removed `.github/workflows/prisma-deploy.yml`; `Tradenext` untouched.

### Change
- `lib/db-guard.ts`: add pure `resolveDbPoolLimits(env, isServerless): {max,min}` + `DbPoolLimits`. `max` = positive-integer `PRISMA_DB_POOL_MAX` override else `isServerless ? 2 : 5`; `min` = `isServerless ? 0 : 1`.
- `lib/prisma.ts`: `createPrisma8Client` uses `{max,min}` from `resolveDbPoolLimits(process.env, isNetlifyRuntime())`; all other options (`idleTimeoutMillis`, `connectionTimeoutMillis`, `statement_timeout`, `query_timeout`) unchanged.
- `lib/db/server.ts`: `poolQuery.max` = resolved max; `min:0` unchanged; other options unchanged.
- New `lib/__tests__/pool-limits.test.ts` (4): serverless cap `2/0`, local `5/1`, positive-integer `PRISMA_DB_POOL_MAX`, invalid overrides (`""`,`"0"`,`"2.5"`,`"abc"`).

### Additional hardening (DB-down leader re-probe backoff, re-analysis incident 11:35–13:35 + worker tasks + no telegram)
**Corrected reading:** no `53300` in window; `Connection terminated due to connection timeout` / `timeout exceeded when trying to connect` / `Accelerate` timeouts; can't discriminate local checkout vs server rejection vs pooler/plan/role saturation; `pg_stat_activity`,`max_connections`,`rolconnlimit`,`pg_*pool*`,Netlify concurrency unverified (Prisma reads `approval_required`). 12:15 one instance `SQLite totalRows=3124` partial + claimed + started + cron + `Daily Recommendations` + `AI Connection Test`, then failed; leadership churn. Worker admin `Daily Recommendations`,`AI Connection Test`,`Daily Market Sync`,`deploy_prep`,`market_data` `0/3`, `pending past 60 min without being claimed`, `ran past 45 min without completing`, reaped; `12:16` `Cron boot catch-up`. No telegram; no task reached telegram.

**Change:** `lib/services/leader.ts` `acquireLeaderLockDetailed` (`LeaderClaimDetail`, `dbUnavailable`; boolean `acquireLeaderLock` wrapper preserved); `watchLeaderRole` `consecutiveDbDown`; `LEADER_DB_DOWN_MAX_MS = 4 * LEADER_CLAIM_SLOW_MS`; `scheduleProbe(min(LEADER_DB_DOWN_MAX_MS, LEADER_CLAIM_SLOW_MS * consecutiveDbDown))` when `claim.dbUnavailable`; reset `consecutiveDbDown` on `freshForeign`, `acquired`, `onLost`; `!acquired` non-DB `LEADER_CLAIM_SLOW_MS`. No new queries; fail-closed unchanged; no promotion on DB-down; no change `PENDING_STALE_MS`,`TASK_TIMEOUT_MS`,telegram,claiming. Regression `lib/__tests__/leaderDbDownBackoff.test.ts` (3); existing `leader` + `leaderWatch` suites (32).

### Verification (implementer + orchestrator)
- TDD `npx jest lib/__tests__/pool-limits.test.ts --runInBand`: RED 4/4 `resolveDbPoolLimits is not a function` → GREEN 4/4.
- `npx jest lib/__tests__/leaderDbDownBackoff.test.ts lib/__tests__/leader.test.ts lib/__tests__/leaderWatch.test.ts --runInBand`: **32 + 3** incl. backoff **3/3** GREEN; existing leader+watchdog **32/32** GREEN.
- `npx tsc --noEmit` clean.
- `npm run test` (alone): **146/146 suites; 2117 pass /4 skip /0 fail** (pre-existing teardown + negative-case prints only).
- `npm run lint`: 0 errors (pre-existing warnings), `EXITCODE=0`.
- `npm run quickbuild`: **198/198**, `EXITCODE=0`.
- `node scripts/dev-checks/check-doc-sizes.mjs`: OK at implementation time.
- `node scripts/dev-checks/check-tsc-baseline.mjs`: **0/0**.
- `git diff --check`: clean.

### Not verified
Production behavior until deployed; live `max_connections`/role limit; pooled endpoint backend pool size. Remaining lever if cap insufficient: gate non-leader per-instance boot DB work. No Playwright (no UI surface).

## v3.64.11 (draft) — scheduler timezone rescheduling (2026-12-11)

**Root cause.** `lib/services/worker/cron-daemon.ts` `syncCronJobs()` tracked `RegisteredTask.expression` only. `if (existing && existing.expression === expression) continue;` short-circuited before considering `timezone`, so a `node-cron` task already registered with the same expression kept its original timezone when `CronJob.config.timezone` changed. Source schedule itself was already correct: Daily Recommendations `RECOMMENDATION_CRON_EXPR="30 4 * * 1-5"`, `SYSTEM_CRON_TIMEZONE="UTC"`, `04:30 UTC` = `10:00 AM IST`, Mon-Fri.

**Change.** Add `RegisteredTask.timezone`; resolve `timezone` before the early return from per-job `config.timezone` or `DEFAULT_TIMEZONE="UTC"`; reschedule only when expression OR timezone differs: `if (existing && existing.expression === expression && existing.timezone === timezone) continue;`; `existing.task.destroy()` + `cron.schedule(expression, ..., { timezone })`; `tasks.set(job.id, { task, expression, timezone })`. Default timezone UTC; per-job `config.timezone`; system-managed non-UTC warning preserved. No schedule-value change. No change `catchUpMissedCronJobs`, `ensureDailyRecommendationRan`, `spawnDueCronJob`, `RECOMMENDATION_CRON_NAME`, worker, SQLite, API, telegram. No schema/package/env/prod; no API/OpenAPI; no feature plan (bugfix).

**Files.**
- `lib/services/worker/cron-daemon.ts` — scheduler re-registration condition + stored timezone.
- `lib/__tests__/cron-daemon.test.ts` — regression `re-registers when schedule timezone changes even when expression unchanged`.
- Docs: `AGENTS.md`, `.agents/CHANGELOG.md`, this file, `Primer.md`, `agent-memory.md`, `Lessons.md`, `TODO.md`, `.agents/session-todos.md`, session `.agents/sessions/2026-12-11-72df774a/{decisions,flow}.md`; `.agents/docs/tasks-cron-workers.md` scheduler note.

**Verification.**
- Regression test observed RED `length 1`, then GREEN.
- Relevant scheduler tests **57 passed**.
- `npm run test` (alone): **146/146 suites; 2118 passed /4 skipped; 0 failed**.
- `npx tsc --noEmit`: clean.
- `npm run lint`: **0 errors**; existing warnings only.
- `npm run quickbuild`: **198/198**.
- `git diff --check`: clean.

**Not done / blocked.**
- Production `outbound_notifications`, `cron_jobs`, `worker_tasks` NOT queried; Prisma read approval expired undecided. No production schedule drift verified; no production triggering verified; no production schedule correction. No production change.
- Existing observed repo-session evidence: Daily Recommendations at 12:16 was `Cron boot catch-up`, not scheduled `30 4`, recovering overdue `nextRun`; source expression itself was already correct. Late catch-up can cause non-morning delivery; user selected only schedule correction, not removal of late catch-up. `catchUpMissedCronJobs` + `ensureDailyRecommendationRan` intentionally preserved.
- Swagger/OpenAPI not applicable (no API route contract change). `netlify/functions/worker-dispatch.mjs` stale one-minute comment not changed; verified schedule is `*/5 * * * *`. `.agents/docs/tasks-cron-workers.md` stale one-minute scheduled-function line corrected to five-minute.

---

## v3.64.12 (draft) — Add `spec-driven-development` skill (2026-12-11)

**Scope.** Check canonical `.agents/skills`, legacy skills, `.opencode`, `.claude`, OpenCode auto-discovery, remote Superpowers, `product-capability`, `writing-plans`, matrix; no existing `spec-driven-development` skill; only `.agents/rules/spec-driven-development.md`. Add canonical `.agents/skills/spec-driven-development/SKILL.md`, **thin wrapper** not duplicate; read repo rule. Register `.agents/AGENT-SKILL-MATRIX.md`. No `.opencode/skills`; no package/schema/env/prod; no nested; no auto git.

**Workflow.** `product-capability` → `.agents/specs/NN-<feature>-capability.md` with `CAPABILITY`,`CONSTRAINTS`,`IMPLEMENTATION CONTRACT`,`NON-GOALS`,`OPEN QUESTIONS`,`HANDOFF`; `OPEN QUESTIONS` + human approval blocks; `HANDOFF=ready for direct implementation` required. Approved capability + `.agents/specs/NN-<feature>.md` spec + human approval + `writing-plans` + `.agents/plans/NN-<feature>.md` + human approval before implementation. No invented product truth; verified vs proposed. Trivial documented exceptions only. Canonical templates + verification + docs. **No code** except harness/doc bookkeeping.

**Verification.** `skill` **RED `Unable to load skill`** before creation; **GREEN `skill({id:"spec-driven-development"})`** after; harness `system-update` confirms discovery. `node scripts/ci/validate-skill-host-compat.js` attempted; **script absent** `Cannot find module`; no repo-native replacement found. `check-doc-sizes` + `git diff --check`. No app test/typecheck/build run because no app code changed; no tested claims about app. `skill-host-compat` compatibility not verified.

**Spec 50 checkpoint.** `.agents/specs/50-decision-engine-tuning-capability.md` DRAFT `needs product clarification first`; production Daily+Swing Decision Engine Tuning + verified existing `OutboundNotification` gaps; no implementation; no schema. **Open questions** param inventory, bounds, performance attribution + evaluation, `paramSetId`, `Secret.metadata`, notification `userId` + type groups, admin UX + rollout + permissions. No claim notification `userId` exists; no duplicate notification table. Existing `OutboundNotification`,`recordOutboundNotification`,`/admin/utils/notifications`,`GET/PATCH /api/admin/notifications`, recipient/type/message/timestamp/status fields remain.

---

## v3.64.13 (draft) — Notification admin Zod/date filters, Spec50 drafts, authenticated UI verification (2026-12-12)

**Scope.** User verified local Docker PG16 + Redis running. Tier A parallel streams: `planner` completed Spec50 DRAFT `.agents/specs/50-decision-engine-tuning.md` + `.agents/plans/50-decision-engine-tuning.md` with PROPOSED defaults/OPEN QUESTIONS/human gates; `e2e-runner` completed authenticated admin UI verification; `tdd` completed notification Zod + SQLite `from`/`to` bug fix. No implementation of Decision Engine; no schema/package/env/prod; no nested; no auto git.

**Notification fix.** `app/api/admin/notifications/route.ts`: Zod `listQuerySchema`/`patchBodySchema`; GET invalid `from`/`to`/`limit` + PATCH malformed `action`/`ids` → 400; admin auth/response shapes preserved. `lib/services/outboundNotificationService.ts`: `validDateFilter()` + forwards `from`/`to` to SQLite/Prisma. `lib/sqlite.ts`: `from`/`to` in get/count opts + SQL `created_at >= ?` / `<= ?` ISO bounds; invalid strings skipped. Three new test files; TDD RED 6 failed/3 passed → GREEN 11/11. SQLite ISO lexicographic comparison caveat recorded; existing legacy non-ISO mirror rows may need separate repair.

**Evidence.** Local Docker `tradenext-db-1` healthy :5432, `tradenext-redis-1` healthy :6379. Authenticated admin login 200; 7 pages `/admin`, `/admin/ai`, `/admin/utils/notifications`, `/admin/utils/cron`, `/admin/utils/workers`, `/admin/utils/tasks`, `/admin/recommendations/daily` all HTTP 200, 0 console errors, 0 local 4xx/5xx, 0 overflow 375/1440, dark/light OK. One dev-only first `/` render `chunk.reason.enqueueModel is not a function` from React canary mismatch; not on admin pages. Production read-only aggregate (approved, timestamp/type/status only): Daily sent 5 last `2026-12-10T18:47:30Z` (00:17 IST Dec11), failed 3; Swing sent 3 Dec11 `16:17Z`/`17:25Z`/`18:21Z` (21:47/22:55/23:51 IST), failed 2. No message/recipient/chat IDs or PII queried. Confirms non-morning/late delivery; no production writes.

**Verification (fresh).** Targeted Jest **3 suites/11 tests passed**; full `npm run test` **149 suites; 2129 passed +4 skipped; 0 failed** (pre-existing checker/teardown noise); `npx tsc --noEmit` clean; `npm run lint` **0 errors** existing warnings; `npm run quickbuild` **198/198**; `git diff --check` clean (CRLF notices). Dev server PID 23584 stopped, `:3000` closed. No commit/push/PR/merge/deploy.

**Decision Engine implementation (same draft).** `lib/services/decision-engine-tuning/{types,paramInventory,bounds,persistence,metrics,http}.ts`; 5 admin routes (`config`,`metrics`,`validate`,`apply`,`rollback`); 5 audit tags; admin `/admin/decision-engine-tuning` + nav; client with `select`/`slider`/`input`/`chart`, table fallback, states, confirm+reason; Chrome-only e2e + 3 screenshots + explainer; WebMCP read-only tools feature-detected. Persistence uses transactional `forUpdate` version check and scope-aware inventory. Verified route **19/19**, core unit **23/23**, Chrome e2e **3 passed**, full Jest **154/154 (2180 pass /4 skip; 0 fail)**, `tsc` clean, lint **0 errors**, quickbuild **204/204**. No schema/package/env/prod; no production write.

**Performance tab bugfixes (same draft).** `lib/services/recommendationPerformanceService.ts` now rounds confidence, exposes `analysisMode` as a column, and maps the UI `tracking` filter to `active` + legacy `tracking` (Prisma 8 `status.in`, SQLite fallback parity); `app/api/recommendations/performance/route.ts` accepts `active`/`expired`; `app/api/admin/recommendations/route.ts` counts both; `PerformanceTab.tsx` adds badges/pills, rounded confidence and mode chip; `persistSwingTrackers` invalidates the performance cache after writes. TDD: RED then GREEN; targeted **3 suites/97 tests passed**; full Jest **154/154 (2180+4)**; `tsc` clean; lint 0 errors; quickbuild **204/204**. Not implemented (needs a new spec + approval): same-day Swing/Daily visibility, per-run promotion, tracker expiry/lifecycle, Swing performance read surface. Cross-check findings recorded, not fixed: `DELETE /api/alerts` missing though UI calls it; unauthenticated `/api/cache`, `/api/ingest/run`, `/api/ingest/from-zip`, `/api/alerts/check`; `from-zip` detached process with caller path; `/api/admin/db-health` + `/api/admin/db-usage` lack admin-role check; `/api/admin/nse/results-comparison` enforces nothing; `workers/engine` GET starts services before auth and `autoStarted` is not live truth.

**Documentation sweep.** Three disjoint streams created `docs/explainers/user-pages-and-apis.html` (37 pages/128 routes), `admin-pages-and-apis.html` (35 pages/78 admin route files), `platform-capabilities.html` (8 subsystem groups); orchestrator added `docs/explainers/index.html`. Source-verified only, no fabricated screenshots, runtime marked unverified. No app/schema/package/env/prod change; no auto git.

**Spec 52 admin API auth hardening (user-approved).** `.agents/specs/52-admin-api-auth-hardening.md` + `.agents/plans/52-admin-api-auth-hardening.md`. `requireAdmin()` before side effects on `/api/cache` GET, `/api/ingest/run` POST, `/api/ingest/from-zip` POST, `/api/admin/nse/results-comparison` GET (dead public-access block removed). `/api/alerts/check` POST now requires a signed-in user (`401` otherwise) while preserving processing (global-effect design flagged). `/api/admin/db-health` GET/POST and `/api/admin/db-usage` GET add `role === "admin"` (`401` unauth, `403` non-admin). `MarketAnalyticsTabs` renders "Admin access required…" on 401/403 instead of an error dump. New `lib/__tests__/apiAuthHardening.test.ts` (20 tests) + `dbHealthRoute` fixture role. RED `12 failed / 8 passed` → GREEN targeted **41/41**; full Jest **155/155 (2200 passed /4 skipped; 0 failed)**; `tsc` clean; lint exit 0 warnings only. Not changed: `from-zip` path confinement; alert check remains user-triggerable globally.

**Round 4 (captures + /portfolio/new).** Re-captured **35/35 admin** pages and **36/37 user** pages after compile/skeleton waits (Chrome, shared dev server); `/posts/[id]` uncaptured (no local post). Captures moved from gitignored `.playwright-cli/snapshots/` to tracked `docs/explainers/images/` (84 PNGs) with all **78** HTML image references rewritten and verified; explainers updated with per-page figures + explanations. The capture log exposed a real bug on `/portfolio/new`: a conditional `useState` side effect after early returns caused `Rendered more hooks than during the previous render`. Regression `app/portfolio/new/__tests__/page.test.tsx` observed RED, then `useEffect` fix GREEN (2/2). Final gates: `tsc` clean; Jest **158/158 (2231 passed /4 skipped; 0 failed)**; lint exit 0 warnings only; quickbuild **204/204**. No schema/package/env/prod; no auto git.

**Round 3 fixes (user `fix`).** Spec 52 follow-ups: `DELETE /api/alerts` added (UI calls DELETE; ownership-scoped `deleteAlert`, `ALERT_DELETE` audit; GET path kept). `from-zip` path confined to `path.resolve(process.cwd(),"dailyUploads/zip")` with `path.relative` escape rejection (400). `GET /api/admin/workers/engine` now auths first, returns live `isWorkerRunning()` + `getCronDaemonStatus()` (new export; `autoStarted` latch and GET lazy auto-start removed; boot lives in `instrumentation.ts`). `POST /api/alerts/check`: non-admin scoped to own `UserAlert` rows only; system `Alert` + corporate-action scans remain admin-only; global behavior preserved for admins. New `apiHardeningRound2` 14 tests; targeted regression **5 suites / 131 passed**. Spec 53 (user-approved) added `includeToday` (default true) + `scope=daily|swing` read-only SwingSignal projection + `TRACKER_MAX_AGE_DAYS=90` expiry + run promotion (`closed` for absent prior picks; idempotent) + Swing Prisma write-through/cache invalidation + Performance scope selector/badges. `.agents/specs/53-recommendation-lifecycle-swing-surface.md` + `.agents/plans/53-recommendation-lifecycle-swing-surface.md`. TDD caveat: lifecycle stream captured GREEN but **no RED**; recorded honestly. Full Jest then exposed 4 stale next-day assertions in `recommendationsPlanLimitFallbacks.test.ts`, intentionally updated to `includeToday:false` with a Spec 53 comment. Final gates: `tsc` clean; Jest **157/157 (2229 passed /4 skipped; 0 failed)**; lint exit 0 warnings only; quickbuild **204/204**. No schema/package/env/prod; no auto git.

---

## v3.64.16 (draft) — Chartink Decision Engine scan increment (2026-12-14)

Branch `feature/admin-tuning-analytics`. **Verified gates (observed 2026-12-14):** `npx tsc --noEmit` clean; full `npm run test` **186/186 suites, 2477 passed, 4 skipped, 0 failed**; `npm run lint` **0 errors** (warnings only); `npm run quickbuild` success with **212 static pages**. No schema/package/env/prod change; no auto git.

**Engine templates.** Four Decision Engine Chartink templates in `lib/services/chartink-scans/decision-engines.json`: `ENGINE_SWING_BUY`, `ENGINE_SWING_SELL`, `ENGINE_INTRADAY_SHORT`, `ENGINE_BTST_BUY`, registered as the "Decision Engine Scans" category.

**Shared Chartink session.** New `lib/services/chartinkSession.ts`: cookie jar holding `XSRF-TOKEN` + `ci_session` (10 min) and `chartinkFetch` with one 419/403 refresh-retry and one 429 `Retry-After` retry (cap 5s). Used by `chartinkScanService`, `chartinkBacktestService`, `chartinkService`.

**Live validation (2026-12-14).** Swing BUY **8**, Swing SELL **227**, Intraday SHORT **37**, BTST BUY **15** matches. The Chartink UI flow (prompt → Generate → Run Scan) returned the same **8** symbols as the API for Swing BUY (same set; only ordering differs).

**Decision Engine Scan Workflow tab.** Engine dropdown; run now with IST window guards; results table with selection; prediction preview (`ready`/`reduced`/`unavailable`) persisted in `ChartinkScreenerResult.raw`; confirmed publish (`StockRecommendation` + one manual Today's Picks run + one Telegram broadcast, idempotent).

**Visual spec.** `docs/explainers/specs/56-chartink-engine-scan-visual-spec.html`.

**Lesson 197.** Chartink XSRF cookie pair (already appended to `Lessons.md`).

**Open, not fixed.** Chartink webhook receiver not built; dedicated `EngineScanConfig`/`Run`/`Result` tables not built; concurrent confirmed publishes could double-send; remote-DB migration incident still awaiting the owner's decision.

**Confidence formatting fix (2026-12-14).** Every recommendation surface now renders confidence with one decimal (`RecommendationCard`, `HistoryTab`, `SwingCard`, admin daily run detail, Scan Workflow prediction preview, intelligence `VerdictCard`); a raw float like `46.98220064724919%` can no longer reach the UI. Regression guard in `ScanWorkflowSection.test.tsx` (55.126 renders `55.1%`). Verified `tsc` clean and the affected suites 9/9.

**Worker auto-start on task creation (2026-12-14).** `spawnRegularTask` and `spawnAsyncTask` now fire-and-forget `ensureWorkerEngine()`: when no worker is running, the request acquires the `worker` leader lock (`failOpen: false`) and starts the 30 s poll loop, so a task can no longer sit pending with no executor. `spawnCronTask` is excluded to avoid re-entering the poll loop. Verified `worker-engine` + `task-orchestrator` suites **69/69**; `tsc` clean.

**Post-PR increment (2026-12-14).** deploy_prep per-step timeouts (flush 2 min, ensure 1 min, mirror 2 min), enqueue dedupe and a 5-minute runner budget; the workers engine badge now says "running on another instance · holder" instead of a false "not started"; shared Chartink session (`XSRF-TOKEN` + `ci_session`, 10-minute jar, one 419/403 refresh retry, one 429 `Retry-After` retry capped at 5 s) used by the scan, backtest and legacy clients; Scan Workflow predict/publish (selection, `ready|reduced|unavailable`, confirmed publish to `StockRecommendation` + one manual Today's Picks run + one Telegram broadcast, idempotent); swing reliability: claim-first Telegram delivery (no resend when the marker write fails), bounded `swing_performance` (300 signals / 5 min) and 45-day expiry including price-less rows; confidence rounded to one decimal in every Telegram builder. Targeted suites pass, `tsc` clean.

**E2E spec refresh (2026-12-15).** `e2e/decision-engine-tuning.spec.ts` now mocks `/analytics` (cards + series) and the config history instead of `/metrics`, asserts the Daily/Swing tablist instead of the removed Scope combobox, and checks the real read-only evidence plus the series-table fallback. Verified `npx playwright test e2e/decision-engine-tuning.spec.ts --project=chromium` → 4 passed.

**Docs updated.** `AGENTS.md` v3.64.16; `.agents/CHANGELOG.md` + this file; `TODO.md`; `Primer.md`; `agent-memory.md`; `HANDOFF.md`; `.agents/handoffs/active/latest.md`; `.agents/session-todos.md`. **Swagger/OpenAPI unchanged** in this doc pass (no route contract documented here).

## v3.64.15 (draft) — Specs 54 + 55 + visual-explainer system (2026-12-13)

Branch `feature/admin-tuning-analytics`. **Verified gates (observed 2026-12-13):** `npx tsc --noEmit` clean; full `npm run test` **180/180 suites, 2403 passed, 4 skipped, 0 failed**; `npm run lint` **0 errors** (warnings only); `npm run quickbuild` success with **211 static pages**; local migration `20261212T2246_add_market_scan` applied to **LOCAL Docker only** (`migration status` Up to date). No auto git.

**Spec 54 (tuning analytics + scoped versions).** Scope-keyed tuning KV with per-scope versions and scoped rollback; in-memory runtime snapshot (60s TTL, fail-safe) consumed by `fallbackAnalysis`/`recommendationLevelEvaluator` with an explicit scope; analytics + drilldown admin routes; tuning UI with Daily/Swing cards, line chart, drilldown, value presets, version history, Swing predictions/frequent stops/signals table.

**Spec 55 (market data + market scan).** NSE mover routes (`volume-gainers`, `price-band-hitters`, `52-week-high`) with normalizers/tests/OpenAPI; market overview on `/markets/analytics` (quote header, mover band, NSE chart deep links, RSS news, fake fallbacks removed); market scan (`MarketScanSlot`/`MarketScanItem`, prediction service, `market_scan` cron `0 4,7,10 * * 1-5` UTC, worker task + runtime budget, admin page with cards/drilldown/selection/confirmed posting to `StockRecommendation` + market watch + Today's Picks + Telegram); dashboard market watch widget + public `/api/market-watch`; admin stock-recommendations Zod validation.

**Visual explainer system.** `.agents/skills/visual-explainer` + `.agents/agents/visual-explainer.md` wired in `opencode.json`; 63 spec explainers + index under `docs/explainers/specs/`; all explainer images converted to WebP; template + README.

**Open findings (recorded, not fixed).** Telegram deliveries page reads `AuditLog` instead of `OutboundNotification` and its breadcrumb always says Overview; dead `/auth` breadcrumb 404; production `/api/admin/recommendations` ~7.3s and stale since 2026-12-10.

**Incident (Lesson 196).** A migration subagent's first `prisma db migrate` resolved `.env` and applied the additive scan migration to the remote db.prisma.io database; no data altered, no rollback attempted.

**Not done.** No production migration/cutover; no auto git; no `.env*`; no secrets.

## v3.64.14 (draft) — Spec 51 admin worker-console resilience (2026-12-13)

**Scope.** User instruction `start implementing spec 51`; Spec 51 status set IMPLEMENTATION STARTED with PROPOSED baseline. Product answers then recorded: **Q4 async Run Now**, **Q5 baseline mirror policy**, **Q6 per-panel baseline (no aggregate endpoint)**, **Q7 redirect to login with "Login expired"**, **Q8 preserve workers backoff**, **Q9 literal badge kinds**. **Q1 idle semantics remains open** (neutral idle/standby states used); Q2 resolved in code; Q3 partially.

**Foundation.** New `lib/admin/resilientFetch.ts` `resilientAdminFetch` (AbortController timeout default 10s, GET-only bounded retry, 401/403 `authExpired`, sanitized `HTTP <n>`, optional schema, never throws, latency). New `app/components/admin/worker-console/ResilientPanel.tsx` (`ResilientPanel` per-panel states + freshness/source; `StatusBadge` neutral idle/standby/not-started, green running/live, grey unknown). Unit tests **9/9** RED→GREEN.

**Pages.** `tasks`: independent task/cron loaders, per-panel retry, stale-while-error, 401 redirect; **2/2** component tests. `workers`: five independent sources, live engine badge, two-step Start/Stop, preserved polling backoff and unmount cleanup; no component test (harness cost documented). `cron`: independent jobs/daemon panels, explicit `running/stale/stopped/unknown`, no swallowed errors; **3/3** tests. `app/auth/signin` shows "Login expired. Please sign in again." for `?expired=1`; tasks/cron 401 tests assert redirect.

**Q4.** `app/api/admin/workers/route.ts` `runNow` no longer calls `executeTask` in-request; it requeues and returns **202 `{success,action,taskId,queued:true,message}`**. New `lib/__tests__/workerRunNowAsync.test.ts` RED `200`→GREEN `202`; worker suites **4/4**.

**Q5.** DB-unavailable GET fallbacks on `admin/cron`, `admin/workers`, `admin/workers/status`, `admin/cron/daemon` serve the SQLite mirror only when `isControlMirrorFresh(table, 5min)`; preserve existing shapes, add `X-Data-Source`/`X-Data-Age-Ms` headers (daemon may include `source`/`ageMs`); stale/empty keeps the existing error. Targeted **26** mirror/status tests.

**Verification.** Full Jest **163/163 suites (2259 passed /4 skipped; 0 failed)**; `npx tsc --noEmit` clean; `npm run lint` **0 errors** (existing warnings); `npm run quickbuild` **204/204**. No schema/package/env/prod; no auto git.
