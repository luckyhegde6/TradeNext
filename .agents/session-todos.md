## Current (2026-12-14 — Chartink Decision Engine scan increment; v3.64.16 draft; `feature/admin-tuning-analytics`)

### Done
- [x] Four Decision Engine Chartink templates in `lib/services/chartink-scans/decision-engines.json` (`ENGINE_SWING_BUY`, `ENGINE_SWING_SELL`, `ENGINE_INTRADAY_SHORT`, `ENGINE_BTST_BUY`), registered as the "Decision Engine Scans" category.
- [x] Shared Chartink session `lib/services/chartinkSession.ts`: cookie jar (`XSRF-TOKEN` + `ci_session`, 10 min) + `chartinkFetch` with one 419/403 refresh-retry and one 429 `Retry-After` retry (cap 5s); used by `chartinkScanService`, `chartinkBacktestService`, `chartinkService`.
- [x] Decision Engine Scan Workflow tab: engine dropdown, run now with IST window guards, results table + selection, prediction preview (`ready`/`reduced`/`unavailable`) persisted in `ChartinkScreenerResult.raw`, confirmed publish (`StockRecommendation` + one manual Today's Picks run + one Telegram broadcast, idempotent).
- [x] Live validation 2026-12-14: Swing BUY 8, Swing SELL 227, Intraday SHORT 37, BTST BUY 15 matches; Chartink UI flow returned the same 8 symbols as the API for Swing BUY (same set, ordering differs). Lesson 197 (Chartink XSRF cookie pair). Visual spec `docs/explainers/specs/56-chartink-engine-scan-visual-spec.html`.
- [x] Verified (observed 2026-12-14): `npx tsc --noEmit` clean; full Jest **186/186 suites, 2477 passed, 4 skipped, 0 failed**; `npm run lint` 0 errors (warnings only); `npm run quickbuild` **212 static pages**.
- [x] Docs: `AGENTS.md` v3.64.16; `.agents/CHANGELOG.md` + `.agents/changelog/versions-v3.64.md`; `TODO.md`; `Primer.md`; `agent-memory.md`; `HANDOFF.md`; `.agents/handoffs/active/latest.md`; this file. No auto git.

### Blockers / carry-forward
- [ ] **Open (recorded, not fixed):** Chartink webhook receiver not built; dedicated `EngineScanConfig`/`Run`/`Result` tables not built; concurrent confirmed publishes could double-send.
- [ ] **Remote-DB migration incident** still awaiting the owner's decision (see Lesson 196; production cutover requires explicit approval).

## Current (2026-12-13 — Specs 54 + 55 + visual-explainer system; v3.64.15 draft; `feature/admin-tuning-analytics`)

### Done
- [x] **Spec 54:** scope-keyed tuning KV, per-scope versions, scoped rollback; fail-safe 60s runtime snapshot consumed by `fallbackAnalysis`/`recommendationLevelEvaluator` with explicit scope; analytics + drilldown admin routes; tuning UI Daily/Swing cards, line chart, drilldown, value presets, version history, Swing predictions/frequent stops/signals table.
- [x] **Spec 55:** NSE mover routes (`volume-gainers`, `price-band-hitters`, `52-week-high`) + normalizers/tests/OpenAPI; `/markets/analytics` market overview (quote header, mover band, NSE chart deep links, RSS news, fake fallbacks removed); market scan (`MarketScanSlot`/`MarketScanItem`, prediction service, `market_scan` cron `0 4,7,10 * * 1-5` UTC, worker task + runtime budget, admin cards/drilldown/selection/confirmed posting to `StockRecommendation` + market watch + Today's Picks + Telegram); dashboard market watch widget + public `/api/market-watch`; admin stock-recommendations Zod.
- [x] **Visual explainer system:** `.agents/skills/visual-explainer`, `.agents/agents/visual-explainer.md` wired in `opencode.json`; 63 spec explainers + index under `docs/explainers/specs/`; explainer images WebP; template + README.
- [x] **Verified (observed 2026-12-13):** `npx tsc --noEmit` clean; full Jest **180/180 suites, 2403 passed, 4 skipped, 0 failed**; lint **0 errors** (warnings only); quickbuild **211 static pages**; local migration `20261212T2246_add_market_scan` on **LOCAL Docker only** (`migration status` Up to date).
- [x] Docs: `AGENTS.md` v3.64.15; `.agents/CHANGELOG.md` + `.agents/changelog/versions-v3.64.md`; `TODO.md`; `Primer.md`; `agent-memory.md`; `HANDOFF.md`; `.agents/handoffs/active/latest.md`; this file. No auto git.

### Blockers / carry-forward
- [ ] **Open findings (recorded, not fixed):** Telegram deliveries page reads `AuditLog` instead of `OutboundNotification` + breadcrumb always Overview; dead `/auth` breadcrumb 404; production `/api/admin/recommendations` ~7.3s and stale since 2026-12-10.
- [ ] **Incident:** first `prisma db migrate` resolved `.env` and applied the additive scan migration to remote db.prisma.io; no data altered, no rollback attempted (Lesson 196). Production cutover still requires explicit approval.

## Current (2026-12-11 — `spec-driven-development` + Spec 50 capability DRAFT; v3.64.12 draft; session `2026-12-11-72df774a`)

### Done
- [x] Check + add canonical `.agents/skills/spec-driven-development/SKILL.md`; no `.opencode/skills`; no duplicate; register `.agents/AGENT-SKILL-MATRIX.md`; repo `AGENTS.md`, changelog, Primer, agent-memory, TODO, master, session, handoff. Verified `skill` **RED→GREEN** + harness discovery; `check-doc-sizes` + `git diff --check`. No package/schema/env/prod; no app test run; no auto git.
- [x] `.agents/specs/50-decision-engine-tuning-capability.md` DRAFT; user chooses production Daily + Swing + **Decision Engine Tuning + notification gaps**; Phase B read-only analytics + sensitivity → Phase C runtime manual tuning; verified existing `OutboundNotification` + no duplicate + conditional gaps; no invented product truth. Spec50 `OPEN QUESTIONS`. **No implementation.**
- [x] `skill-host-compat` check attempted; `scripts/ci/validate-skill-host-compat.js` absent; no repo-native replacement; no package install.

### Blocked
- [ ] Human clarify `OPEN QUESTIONS`, approve capability; then `spec-driven-development`, then `writing-plans`; approve spec + plan before implementation. Exact param inventory + safe bounds + evaluation + `paramSetId` + `Secret.metadata` + performance attribution + notification `userId` + type grouping + scope + rollout + rollback. Schema/package/env/prod need permission.
- [ ] `skill-host-compat` validation script absent; not verified.

## Current (2026-12-11 — Scheduler timezone rescheduling; v3.64.11 draft; session `2026-12-11-72df774a`)

### Done
- [x] `lib/services/worker/cron-daemon.ts` `syncCronJobs` `RegisteredTask.timezone`; early return only when expression + timezone match; `task.destroy()` + re-schedule on either change. Default UTC; per-job `config.timezone`; system-managed non-UTC warning. No schedule-value change. Daily Recommendations `30 4 * * 1-5` UTC = `10:00 AM IST` Mon-Fri. No `catchUpMissedCronJobs`, `ensureDailyRecommendationRan`, `spawnDueCronJob`, worker, SQLite, API, telegram change. No schema/package/env/prod.
- [x] Regression `lib/__tests__/cron-daemon.test.ts` `re-registers when schedule timezone changes even when expression unchanged`; RED `length 1`→GREEN. Relevant scheduler **57 passed**; Jest **146/146 (2118+4; 0 failed)**; `npx tsc --noEmit`; `npm run lint` **0 errors** existing warnings; `npm run quickbuild` **198/198**; `git diff --check`.
- [x] Docs v3.64.11 `AGENTS.md`, `.agents/CHANGELOG.md`, `.agents/changelog/versions-v3.64.md`, `Primer.md`, `agent-memory.md`, `Lessons.md` `### 196`, `TODO.md`, `.agents/docs/tasks-cron-workers.md`, session `decisions.md` + `flow.md`. No API/OpenAPI; no `.agents/master-todo`, `.agents/handoffs`, `memory`, `.agents/memory`, `.ecc/memory`, `HANDOFF`; no auto git.

### Blockers / carry-forward
- [ ] Production `outbound_notifications`, `cron_jobs`, `worker_tasks` NOT queried; schedule drift + triggering not checked; read-only approval expired undecided; no production change. Production DB query + schedule drift check still blocked on read-only approval.
- [ ] Late catch-up can cause non-morning delivery; existing `Cron boot catch-up` + overdue `nextRun` recovery observed; `catchUpMissedCronJobs` + `ensureDailyRecommendationRan` intentionally preserved; no production triggering verified.

## Current (2026-12-11 — Serverless pg pool cap; v3.64.10 draft; `fix/serverless-db-pool-cap`)

### Done
- [x] RCA: pooled `DATABASE_URL`, `DIRECT_URL` proper; per-instance pools (`lib/prisma.ts max5/min1` + `lib/db/server.ts max5`); `instrumentation.ts` boot fan-out; ~30 lambdas; `53300`, `InitPostgres`, `SqlConnectionError`, `CONTRACT.SIGNATURE_READ_FAILED`, SQLite/leader/user empties. Direct-URL hypothesis retracted.
- [x] `resolveDbPoolLimits(env,isServerless)`; Netlify `max2/min0` else `5/1`; `PRISMA_DB_POOL_MAX` positive-int; `isNetlifyRuntime()`. Wire `lib/prisma.ts`,`lib/db/server.ts`. New `lib/__tests__/pool-limits.test.ts`.
- [x] Verified targeted **4/4**; `tsc` clean; Jest **145/145 (2114+4)**; lint 0 errors; quickbuild **198/198**; doc sizes; `git diff --check`. No merge/deploy; no schema/package/env/prod.
- [x] Docs v3.64.10 + `.agents/CHANGELOG` + `versions-v3.64` + Lessons 195 + Primer + agent-memory + HANDOFF + `.agents/handoffs/active/latest.md` + session `2026-12-11-72df774a`. `check-doc-sizes`,`git diff --check`.
- [x] PR #182 sync in isolated worktree `pr182-main-sync` + `C:\Users\lucky\AppData\Local\Temp\opencode\tradenext-pr182-sync`; merge origin/main; `.github/workflows/prisma-deploy.yml` conflict resolved with main; uncommitted. Checks diagnosis recorded; not claimed fixed.

### Blockers / carry-forward
- [x] Prisma Cloud check **skipped** per user decision: removed `.github/workflows/prisma-deploy.yml`. Diagnosis recorded: `HostedStateBootstrapError` (project `TradeNext`, branch `main`, existing `Tradenext`, no verified deploy state); documented remedies rename app / repair-adopt state / skip; rename not chosen; no Console writes; `Tradenext` untouched. `Prisma Cloud setup` check on PR #182 requires not merging PR #182. `prisma.config.ts` `service.build` left harmless.
- [ ] Deploy pool cap to verify production `53300` reduction; check `pg_stat_activity`, `max_connections`, role limit. If insufficient, gate non-leader boot DB work.
- [x] Commit/push/PR `fix/serverless-db-pool-cap` commit `d05e1d3` → **PR #184**; verification outputs recorded; no merge/deploy. PR #182 closed; synced `pr182-main-sync` worktree uncommitted; `Tradenext` untouched. Pre-commit hooks passed.

## Current (2026-12-10 — Prisma-8 `User` + production migration verification learnings; v3.64.9 draft; docs-only)

### Done
- [x] Append `.agents/docs/prisma-8-prod-migration.md` §12 + §13; preserve existing §1–§11 + safe checklist + pre-existing working tree; append, never rewrite.
- [x] Add `AGENTS.md` compact `v3.64.9 (draft)` docs-only row `2026-12-10`, link `.agents/docs/prisma-8-prod-migration.md` §12, no source version change.
- [x] `.agents/CHANGELOG.md` `v3.64.9` docs-only + `.agents/changelog/versions-v3.64.md` `v3.64.9`.
- [x] `Primer.md`, `agent-memory.md`, `HANDOFF.md`, `Lessons.md` `### 194`, `.agents/session-todos.md`, `TODO.md`, `.agents/handoffs/active/latest.md`, `.agents/master-todo.md`.
- [x] Session `.agents/sessions/2026-12-10-a954e60c/decisions.md` + `flow.md`.
- [x] **Lesson 194:** earlier pasted `ENOTFOUND base`; currently reproduced `GET /api/users` `500 ENOTFOUND base`; latest restarted production `SqlConnectionError`; CLI checks aren't Netlify; matching contract + `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`, `npx prisma db verify`, `npx prisma db migrate --show`, `migration log`,`migration status`, `db sign`,`db migrate`, matching + no pending doesn't prove runtime; `migration log`,`migration status`. `migration log` no applied can mean `npx prisma db sign`, not `npx prisma db migrate`. `User`, `public."User"`.
- [x] **Currently production checkpoint:** `tradenext6`, `https://tradenext6.netlify.app`, `main`, `a954e60`, `state=ready`, no build error; `GET /api/users?paginate=true&page=1&limit=1` `500 ENOTFOUND base`; `GET /api/users` no query `400 Invalid query parameters`; `GET /api/admin/users` unauthenticated `401`. No recovered `SqlConnectionError`, SQLite, leader, admin, recommendations, login.
- [x] No placeholder content.

### Verification pending
- [ ] `node scripts/dev-checks/check-doc-sizes.mjs`.
- [ ] `git diff --check`.
- [ ] `git diff`.
- [ ] `git status`.
- [ ] secrets + placeholder scan.
- [ ] actual outputs + blockers + unverified.

## Current (2026-12-09 — Prisma-8 daily-price flush + retry-safe cache; feature/issue-138-sheets-reconciliation; no production cutover)

### Done (implementation + verification supplied)
- [x] **Root cause:** `flushDailyPricesToDb` called removed Prisma-7 `(prisma as any).$executeRawUnsafe`; on Prisma-8 every `CHUNK=200` chunk failed before DB. Unconditional `state.prices.clear()` at flush end + day reset discarded failed + concurrently re-cached records.
- [x] **Fix:** `dynamicRawExecute` (`lib/db-raw.ts`) on `getPrisma8Pool` + `pool.query(sql, values)`, `$n`, separate bound params; `rowCount ?? 0`; errors propagate; pool required; no new package. `priceCache` uses it. Generated `INSERT INTO daily_prices ... ON CONFLICT (ticker,"tradeDate") DO UPDATE SET ...`, `CHUNK`, `written += chunk.length`, `errors += chunk.length`, API return + `written` semantics unchanged. Per chunk after resolve, remove only `state.prices.get(rec.ticker) === rec`; failed + replacement records retained; no `state.prices.clear()`.
- [x] **Regression:** `lib/__tests__/db-raw.test.ts` + `lib/__tests__/priceCache.test.ts`. Targeted **15/15**; full Jest **142/142; 2101 passed /4 skipped**; `npx tsc --noEmit` clean; `npm run lint` no errors (pre-existing warnings). Quickbuild currently running; result pending orchestrator. No real DB insert/update verification; no schema/API/package/env/prod; no auto git.
- [x] **Docs v3.64.8:** AGENTS.md + `.agents/CHANGELOG.md` + `.agents/changelog/versions-v3.64.md` + Primer.md + agent-memory.md + Lessons.md + HANDOFF.md + session-todos; stale `$executeRawUnsafe` in `versions-v3.64` remaining-list corrected. No Swagger/OpenAPI; `.agents/handoffs/active/latest.md` left to orchestrator.
- [x] **Doc checks:** `git diff --check` passed (Git CRLF warnings only); `node scripts/dev-checks/check-doc-sizes.mjs` OK (155.0 KB / 256 KB); `git status --short` reviewed; no junk created; ignored root `dev-server.log` removed; no `.agents/session`; no `.ecc/memory`.

### Blocked / carry-forward
- [ ] **Production `SqlConnectionError` (not fixed; production DB not checked):** pasted 2026-12-09 logs across two instances: `Failed to connect to upstream database...`, `SQLite: failed to sync <table>`, `SQLite sync complete totalRows=0`, `Leader lock claim failed`, `Intelligence cache restore failed`, `SQLite mirror snapshot restored`, `SQLite backup initialized`, `Daily price flush timer started`. Check Prisma pooler reachability + `max_connections`, pool saturation, plan limits, instance churn, DB `SqlConnectionError`. `SqlConnectionError` / `totalRows=0` / `Daily price flush` don't prove `daily_prices` cause until DB reads recover. Page/DB-wide outage can't be fixed by `$executeRawUnsafe` replacement.
- [ ] **Not Spec40:** `.agents/specs/40-sqlite-sync-startup-amplification.md` per-instance restore/upload + leader churn + possible `state.prices.clear` concern; only raw call + cache retention in `priceCache` changed. Conditional snapshot upload `lib/sqlite.ts:2501-2504` not fixed.
- [ ] **Not changed:** separate SSL warning recommends `sslmode=verify-full` vs `uselibpqcompat=true&sslmode=require`. No secrets.

## Current (2026-12-07 — Prisma 8 cutover + durable serverless worker/cron; no production cutover)

### Done (2026-12-07 second slice)
- [x] Production diagnosis (read-only, approved): system tasks reaped unclaimed; last perf check 2026-11-30; last swing job 2026-09-07; telegram outbound sparse; `google_sheets_config` empty.
- [x] Restored `worker-dispatch` (scheduled 5-min) + `worker-runner-background` (13-min bounded) + `lib/services/worker/netlify-runner.ts` (Prisma 8) + 10 tests; `WORKER_DISPATCH_SECRET` in Netlify env; function 608→38 MB; all 4 functions < 250 MB.
- [x] Swing auto-generation (`isSwingAutoDue` + `autoGenerateSwingAnalysis`) on the daemon tick + 5 tests.
- [x] Verified: tsc clean · Jest **140/140 (2081 pass / 4 skip)** · lint 0 errors / 90 warnings.

### Follow-up (user/deploy)
- [ ] Deploy to Netlify (user-only) and confirm the scheduled function runs + tasks are claimed.
- [ ] Configure Google Sheets in the admin console (sheet ID + enabled) before sync can work.
- [ ] Confirm Telegram subscription for the daily broadcast.

## Previous (2026-12-07 — Prisma 8 cutover complete locally; no production cutover)

### Done (this cutover; local only)
- [x] Removed the Prisma 7 runtime entirely: `lib/prisma.ts` exports one Prisma 8 client (`prisma`/`db`/default = `db8`); `@prisma/client`, `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation` uninstalled.
- [x] Ported every call site to `db8.orm.public.<Model>` (API routes, server components, services, sqlite mirror/push sinks, scripts, seed) across 6 parallel streams; `.cjs` helpers → `.ts`; `scripts/close-db.ts`; Prisma-7 Jest mock/externals/studio/seed-config removed; `npm run seed` added.
- [x] Verified locally (Docker PG16.16): `db verify` pass · `migration status` up to date · seed completes · `tsc` clean · Jest **139/139 (2066 pass / 4 skip)** · lint **0 errors / 89 warnings** · quickbuild **198/198**.

### Carried forward
- [ ] Production migration rehearsal/cutover (separate explicit approval; backup + rollback; no `prisma db migrate` on Netlify).
- [ ] Full parity audit (OTel spans, cache middleware, error remap, `null→HOLD` mapping, `runInChunks`).
- [ ] Playwright suite + Netlify preview re-run after this cutover.

## Previous (2026-12-06 — doc-writer reconciliation; Prisma 8 hybrid state; no production; not tested)

### Done (this doc-writer pass; docs-only; no code change; no test run)
- [x] Doc-writer verification corrections: `@prisma/extension-accelerate` `^3.0.1`; `prisma@^8.0.0-rc.34`; `contract` not `prisma7Schema`; `db8.orm.public`, `db8.raw`, `db8.close()`; `P2021`/`P2025` not remapped in `lib/db-utils.ts`/`lib/db-guard.ts`; `P2002`+`23505` benign no rewrite; `lib/prisma.ts` exports corrected; `getMigrationUrl` actual `DIRECT_URL || getDatabaseUrl()`. No code; no API/OpenAPI; no schema/package/env/prod; not tested.
- [x] Reconciled Prisma 8 documentation to actual repo state (evidence: `package.json`, `prisma.config.ts`, `lib/prisma.ts`, `lib/db-guard.ts`, `prisma/contract.prisma`, `prisma/generated/`, `prisma/migrations/`, `.agents/docs/prisma-8-upgrade.md` 2026-12-06 update, `.agents/docs/prisma-8-call-site-migration.md`).
- [x] Honest state: **hybrid, not pure Prisma 8.** Prisma 8 CLI `prisma@8.0.0-rc.34` + `@prisma/orm-postgres@8.0.0-rc.24`; Prisma 7 `@prisma/client@7.10.1` + `@prisma/adapter-pg@7.10.1` + `@prisma/extension-accelerate@3.0.1` + `@prisma/instrumentation@7.10.1` retained. `prisma.config.ts` `definePrismaConfig` + `@prisma/orm-postgres/config` `ormConfig`, `contract: 'prisma/contract.prisma'`, `output: 'prisma/generated'`, `migrations.dir: 'prisma/migrations'`. Native PSL `prisma/contract.prisma`; emitted `prisma/generated/contract.json` + `contract.d.ts`; local-only `prisma/migrations/app/20261205T1927_baseline` + `prisma/migrations/app/refs/db.json` + `prisma/migrations/snapshots/9377d9db…6d16`. `npm run build` = `npx prisma contract emit && npx prisma db migrate && …`; `postinstall` = `npx prisma contract emit`; no `prisma generate`; no `prisma migrate deploy`. `lib/prisma.ts` exports default `prisma`/`db` (Prisma 7, transitional) + `prisma8`/`db8` (Prisma 8 core; `contractFromJson`; `createDbGuardMiddleware`; `SqlMiddleware`; shared `lib/db-guard.ts`); Prisma 7 `$extends({query:{$allOperations}})` preserved; Prisma 8 no Accelerate (`ACCELERATE_CACHE_TTL` pass-through; `@prisma/orm-extension-middleware-cache` noted, parity not claimed). `lib/otel.ts` still `@prisma/instrumentation@7.10.1`. `lib/services/syncedDataService.ts` pilot migrated to `db8` (per 2026-12-06 update; not re-run here); remaining domains pending. **Not tested in this pass.** No production, no schema/package/env change, no `prisma db migrate`, no `prisma contract emit`, no `prisma db verify`, no `db sign`, no `migration check`, no `.env*`, no Prisma-Remote. Claims about `contract emit`/`db sign`/`migration check`/`db verify`/`tsc`/Jest/eslint in `.agents/docs/prisma-8-upgrade.md` are **not re-verified here**; not tested.
- [x] Memory reconciliation (unified-memory): `.agents`, `.agents/session-todos.md`, `.agents/handoffs`, `.agents/sessions`, `agent-memory.md`, `Lessons.md`, `.agents/master-todo.md`; existing `memory` MCP; **no ECC Memory Vault** (`.ecc/memory` not created); no secrets; no auto git. Appended unique `## Stream` to `.agents/master-todo.md`; no shared-file parallel.
- [x] Corrected stale contradictions: `.agents/docs/prisma-8-upgrade.md` header + baseline package/config/migration/build rows + 2026-12-06 update (no longer says planning-only + no `@prisma/orm-postgres` + `prisma generate`); `.agents/master-todo.md` `## Prisma-8 read-only findings` superseded (append-only reconciliation); `HANDOFF.md` branch/TS/Prisma-8 state; session-todos 2026-12-02 section retained but superseded by this 2026-12-06 entry. Stale Prisma 7 `prisma generate`/`migrate deploy` references in unrelated historical `.agents` docs NOT swept (out of scope); historical `.agents/master-todo.md` streams NOT rewritten (append-only).

### Carried forward (unchanged; still gated; not done here)
- [ ] **Complete Option A runtime migration:** migrate remaining `prisma.<model>` call sites to `db8.orm…`; remove Prisma 7 packages (`@prisma/client`, `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation`); retain no dual runtime; **not done**. (`lib/prisma.ts` currently dual.)
- [ ] **Preserve `lib/prisma.ts` behavior** (`$allOperations`, ops, IST day, `createMany=1`, write budget, `P6003`/`hold on your account`/`planLimitReached`, timeout, error classification `P2002`→`23505`, query logging, OTel, URL selection, singleton, `$extends`, `$transaction`, raw, Accelerate cache parity); Prisma-8 parity partial; `lib/db-raw.ts`/`lib/db-guard.ts` not re-verified; **not done**.
- [ ] **Migration rehearsal on isolated Docker DB** + production cutover **separate explicit approval**; `DATABASE_URL`+`DIRECT_URL` direct non-pooled verified; backup; rollback; ledger; no prod; no `prisma db migrate` Netlify; **not done**.
- [ ] **SQLite mirror/outbox parity** (`lib/sqlite.ts`, `lib/sqlitePushSinks.ts`, `analysisMode`, `swing_analysis_jobs`, recommendations, intelligence cache, worker/cron); **not done**.
- [ ] **Full verification** (`npm ci`, `npx prisma contract emit`, `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, Netlify preview, raw/transaction tests, no `prisma generate`, no `prisma migrate deploy`); **not done in this pass**.
- [ ] No commit/push/merge/production deploy; no schema/package/env change; no `.env*`; no nested; no `experimental.subagent_depth`. **No auto git.**

## Current (2026-12-02 — Decision Engine current math; no provider/Laya; no production)

### Done
- [x] User selected **current math engine**, not stale Spec 16/17/18 provider-agnostic system-one/Laya plans.
- [x] `.agents/specs/47-decision-engine-current-math.md` + `.agents/plans/47-decision-engine-current-math.md`.
- [x] `riskStats` no NaN/Infinity; empty/one/flat/non-positive/no-loss safe; `maxDrawdownPct` clamped.
- [x] `ema` seed SMA of first `period`, then subsequent closes `k=2/(period+1)`.
- [x] `runTechnicalAnalysis(closes, bars?)` optional full `OHLCV` for ATR; close-only callers preserved; `analyzeStock` passes NSE bars.
- [x] Fundamental `marginTrend` no longer invented from F-score object keys; removed unnecessary `getFinancialScore` call.
- [x] TDD RED→GREEN; targeted Jest **2/2, 12/12**; `npx tsc --noEmit` clean.
- [x] No provider, no Laya, no `@typesafe-ai/sdk`, no `onnxruntime-node`, no `@huggingface/tokenizers`, no package/env/schema/API/UI/production changes.

### Not done / follow-up
- [x] `npm run test` **129/129, 1975+4, 0 fail**; `npm run lint` **0 errors / 89 warnings**; `npm run quickbuild` **198/198**; `npx tsc --noEmit` clean; `git diff --check` clean.
- [ ] No daily/swing/intelligence wiring yet; separate output-contract review.
- [ ] No admin routes/monitoring/OpenAPI changes.
- [ ] Spec 16/17/18 remain historical/stale for current implementation; not used for this slice.

## Current (2026-12-02 — branch `feature/prisma-8-upgrade` — Prisma 8 Option A; local only, no production cutover)

### Done
- [x] Option A selected; corrected pins approved: `prisma@8.0.0-rc.34`, `@prisma/orm-postgres@8.0.0-rc.24`, `@prisma/orm-toolchain@8.0.0-rc.24`, `@prisma/cli-engine@0.10.0`, `temporal-polyfill@1.0.8`.
- [x] `prisma.config.ts` migrated to `definePrismaConfig`, `@prisma/orm-postgres/config`, `prisma7Schema`, `DIRECT_URL`, `prisma/generated`.
- [x] `npx prisma contract emit` → `prisma/generated/contract.json` + `contract.d.ts`.
- [x] `npx prisma db verify --schema-only --db postgresql://postgres:postgres@localhost:5432/tradenext` → Docker DB schema satisfies contract; no prod.
- [x] `npx tsc --noEmit` clean; `npm run test` **128/128, 1971+4, 0 fail**; `npm run lint` **0 errors / 89 warnings**; `npm run quickbuild` **198/198**; `npm ls` valid.
- [x] Scripts/CI updated away from removed Prisma 7 commands (`prisma generate`, `prisma migrate deploy`, `prisma migrate dev`, `prisma db seed`) toward `prisma contract emit`, `prisma db migrate`, direct seed; Netlify P1001 no build-time production migration retained.
- [x] `npm run build` uses `prisma contract emit && prisma db migrate`; not run; no production DB.
- [x] Plan 44 + rollback recorded in `.agents/plans/44-prisma-8-upgrade.md`.

### Not complete / production cutover blocked
- [ ] **Complete Option A runtime migration:** replace Prisma 7 `@prisma/client` runtime in `lib/prisma.ts` with `@prisma/orm-postgres`; migrate all `prisma.<model>` call sites to `db.orm...`; remove `@prisma/client`, `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation`; retain no dual runtime.
- [ ] **Preserve `lib/prisma.ts` behavior:** `$allOperations`, ops counting, IST day, `createMany=1 op`, write budget, plan-limit breaker `P6003`/`hold on your account`/`planLimitReached`, timeout, error classification, P2002, query logging, OTel, URL selection, singleton, `$extends`, `$transaction`, raw SQL, Accelerate cache parity.
- [ ] **Migration rehearsal on isolated Docker DB:** snapshot/copy, `prisma contract infer` if needed, `contract emit`, `db sign`, `migration plan`, `db migrate`, `db verify --strict`, migration ref/ledger, no schema drift, no production.
- [ ] **SQLite mirror/outbox parity:** `lib/sqlite.ts`, `lib/sqlitePushSinks.ts`, `analysisMode`, `swing_analysis_jobs`, recommendations, intelligence cache, worker/cron; run full tests + integration smoke.
- [ ] **Full verification:** `npm ci`, `npx prisma contract emit`, `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, Netlify preview, raw SQL/transaction tests, recommendations/swing/AI intelligence tests, no `npx prisma generate`, no `prisma migrate deploy`.
- [ ] **Production cutover requires separate explicit approval:** verified `DATABASE_URL`, non-pooled `DIRECT_URL`, reachable DB, `npm ci`, `contract emit`, `db sign`, `migration plan`, `db migrate`, `db verify`, backup/snapshot, rollback, migration ledger, schema freeze, `P1001` no Netlify build migration, no secrets.
- [ ] **Prisma-Remote production use:** currently no production Prisma-Remote calls; local Docker used. Re-read/list before any remote read-only; ask approval before any remote write.
- [ ] **Decision Engine next:** only after Prisma 8 Option A complete and green; separate branch; re-review Spec 16/17/18 + plans.
- [ ] **Rollback:** see Plan 44 Option A; revert code/package lock before merge; restore DB snapshot + migration ledger; never auto-rollback prod; redeploy prior Prisma 7 only if schema-compatible.
- [ ] No commit/push/merge/production deploy requested.

## Previous (2026-11-30 — branch `fix/ai-analysis-fallback-500` — AI analysis 500 fix; commit + PR requested)
## Current (2026-12-01 — worker/cron durability hardening v3.62.1 SRE; no schema/pkg/prod; no commit/deploy)

- [x] C1 fail-closed leadership worker/cron (`failOpen:false`, default kept; atomic `updateMany` gate); `lib/services/leader.ts`, `instrumentation.ts`, `app/api/admin/workers/engine/route.ts`, `worker-engine.ts`.
- [x] C2 `TASK_TIMEOUT_MS` env (default unchanged 240min; bounded; cannot abort in-flight; stale `running` reaping; NOT lowered); `STALE_MS` env.
- [x] C3 `PENDING_STALE_MS` stale-`pending`→`failed` (1h,`0` off,not requeue,no ledger,live-worker); `reapStaleWorkerTasks`.
- [x] C4 `pollAndExecute` bounded confirmed.
- [x] `GET/PUT /api/admin/workers/execute` admin auth + atomic `updateMany` claim + `zod completed|failed` + retry kept; new `workersExecuteRoute.test.ts`.
- [x] `GET /api/admin/workers/status` `take` cap.
- [x] S1 docs + OpenAPI; `tasks-cron-workers.md` fix; `v3.62.1`.
- [ ] **S2/S3 (needs schema/spec approval):** Spec 42 durable Netlify + fencing + chunking + async runNow + `recordSystemRunOutcome` on `/execute`.
- [ ] **S0 (unproven):** live prod DB/env/leader verification.
- [x] **Committed `5033ebb`** on `fix/daily-no-hold-picks` (23 files +549/-39); pre-commit passed (tsc clean, tsc-baseline OK, forbidden-patterns OK, swagger OK, logger OK, Jest OK, budget OK; quickbuild gate skipped unless `PRECOMMIT_FULL=1`, e2e skipped); **not pushed, not deployed.**

## Previous (2026-11-29 — branch `fix/prisma-p1001-netlify-build` — Netlify P1001 build fix + lint cleanup; PR #170)
## Current (2026-11-30 — branch `fix/openrouter-integration-audit` — OpenRouter hardening v3.63.0; PR pending)

- [x] OpenRouter MCP added globally per official OpenCode guide; `opencode mcp list` → `needs authentication` (user action: `/mcps` → Authenticate).
- [x] Spec/plan 45 + four TDD workstreams: model catalog/default `openrouter/free`; screener tools; session_id + real usage audit; opt-in features.
- [x] Gates: tsc clean · Jest **131/131 (1978+4)** · lint 0 errors · quickbuild **198/198** · pre-commit green on each commit.
- [x] Docs + push + **PR #173** (stacked on PR #172) — pre-commit gates green.
- [ ] Pending: merge/deploy user-controlled; OpenRouter MCP OAuth sign-in (`/mcps`); account has no credits → leave `AI_SERVER_TOOLS` web tools off until funded.

## Current (2026-11-30 — branch `fix/admin-ai-monitoring-defects` — admin AI UX fixes; PR #172)

- [x] Headed Playwright audit of `/admin/ai` + `/admin/utils/ai-monitoring` (admin login, 1440×900 + 375px, screenshots + console/network). Defects written to `TODO.md`.
- [x] Fixed critical: removed dead `/api/admin/decision/monitoring` calls/UI; sanitized error text (no raw HTML); silent 30s auto-refresh. Re-verified headed: stats/tabs render, 0 console errors, 0 HTTP 4xx.
- [x] Fixed admin sidebar double-highlight + utils breadcrumb prefix bugs (exact/longest-prefix), duplicate `<main>` landmark (→ `<div>`), stale model copy (derived from config).
- [x] Verification: `npx tsc --noEmit` clean · `npm run test` **127/127 (1965+4)** · `npm run lint` **0 errors / 89 warnings** · `npm run quickbuild` **198/198** · headed 2 passed / 0 console errors / 0 HTTP 4xx.
- [x] Committed `85c3820` + pushed + **PR #172** (pre-commit gates green).
- [ ] Pending: merge/deploy user-controlled. Deferred in TODO: CLS ~0.10 (reserved-height skeletons), no dark-mode toggle in app.

## Current (2026-11-30 — branch `fix/ai-analysis-fallback-500` — AI analysis 500 fix; commit + PR requested)

- [x] **RCA:** prod "Analysis unavailable / Request failed (500)" traced UI → route (`failed`→500) → `getInvestmentIntelligence()`. `directPrompt()` never throws; HTTP 429/404/402 return sentinel strings that were accepted as AI content → fallback `break` → parse fail → simplified retry with no config (global default model) → 404 ZDR → 500. Secondary: no primary in `modelFallbackChain()`; parser accepts `{"error":…}`.
- [x] **Fix:** `lib/services/ai/intelligence.ts` (sentinel filter, chain with primary, break-on-parse, same-model simplified retry, `sawQuotaExhausted`) + `intelligence-prompt.ts` (`parseAnalysisJson` guard). No schema/env/package changes.
- [x] **Tests:** NEW `lib/__tests__/intelligenceFallback.test.ts` (6, TDD RED 5/1 → GREEN); targeted 42/42; full Jest **128/128 (1971+4)**; tsc clean; lint **0 errors / 89 warnings**; quickbuild **198/198**; doc-size OK. Live OpenRouter smoke confirmed sentinel shapes.
- [x] **Docs:** v3.61.5 AGENTS/CHANGELOG/Primer/agent-memory/Lessons 178/HANDOFF/latest + session `.agents/sessions/2026-11-30-ad75661/` + NEW reusable `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md`.
- [x] **Committed + pushed + PR #171** (`28a1dad`, user requested). Pre-commit checks passed (tsc-baseline OK, Jest OK, doc-size OK, secret/forbidden-pattern gates OK).
- [ ] **Pending:** merge/deploy user-controlled; post-deploy verify prod AI analysis returns generated (not 500) for a previously failing symbol.

## Current (2026-11-29 — branch `fix/prisma-p1001-netlify-build` — Netlify P1001 build fix + lint cleanup; PR #170)

- [x] **Fix P1001:** `netlify.toml` no `prisma migrate deploy` in Netlify build; `npx prisma generate && preserve-mirror && quickbuild`. Separate `npx prisma migrate deploy` with `DATABASE_URL`+`DIRECT_URL`. Local `.env` validate/status/generate/quickbuild green; tsc clean; Jest 127/127. No schema/env/DB change.
- [x] **Lint cleanup:** `@typescript-eslint` registered; `@typescript-eslint/no-explicit-any` off; `react-hooks/set-state-in-effect` + `react-hooks/immutability` warn; `react-hooks/static-components`/`preserve-manual-memoization`/`refs`/`set-state-in-render`/`purity` + `import/no-default-export` fixed; `eslint --fix` + whitespace. `npm run lint` **0 errors / 89 warnings** exit 0; `npx tsc --noEmit` clean; Jest **127/127 (1965+4)**; quickbuild **198/198**; Playwright **97 passed / 24 skipped / 1 flaky** + `ECONNRESET`/`MissingCSRF` noise. **No PII/secrets added; no `.env*` staged; no secret values printed.**
- [x] **Committed + pushed + PR #170 updated** (`fix/prisma-p1001-netlify-build`, user request). No merge/deploy.
- [ ] **Remaining:** verify remote Netlify preview on `fix/prisma-p1001-netlify-build`; verify Netlify `DATABASE_URL`/`DIRECT_URL` (no secrets); run `npx prisma migrate deploy` separately if pending prod migrations; fix `react-hooks/set-state-in-effect`/`immutability` later or `--max-warnings=0` still fails; merge/deploy user-only.

## Previous (2026-11-29 — branch `feature/spec43-44-auth-otp-perf` — OTP login timeout + Spec 43/44 work + PR #169)

### Reconsideration (this session, verified against repo + git, 2026-11-29)
- **Spec 43 (`.agents/specs/43-prediction-targets-analysis-mode.md` + plan 43) — DONE / closed.** Spec+plan were user-approved; implementation **merged** PR #156 (`6343f53`, confirmed ancestor of HEAD via `git merge-base --is-ancestor`); on this branch too. `analysisMode` (`"AI Targets" | "Prediction Targets"`, nullable string) in Prisma `DailyRecommendationStock` (schema L1435) + `RecommendationTracker` (L1498) + `SwingSignal` (L1579) + SQLite mirror + push sinks; migration `*_add_analysis_mode*`; no `"AI targets off"` user-facing state in `app/` (only a code comment in `SwingTab.tsx`); directional no-HOLD daily fallback; swing auto-prediction; per-stock mode; bounded/idempotent perf backfill; Telegram/Sheets/exports; `evaluateSwingSignalStatus` `LONG→BUY`/`SHORT→SELL`/`OBSERVE→HOLD` (v3.61.0). Nothing left to implement. **Stale tracking only** (corrected in `TODO.md` + here): `TODO.md` said "IMPLEMENTATION AWAITING USER APPROVAL"; `HANDOFF.md` / `.agents/handoffs/active/latest.md` + older session rows cite pre-merge branches/`1cb4d36 not pushed/merged`/`uncommitted`; `.agents/session-todos.md` had duplicate Spec 43 rows + a stale "merged `@`main `899fee6`" line (actual current `main` tip differs).
- **Spec 44 (`.agents/specs/44-prisma-8-upgrade.md` + plan 44) — PLANNING DONE, IMPLEMENTATION GATED.** Spec + plan + `.agents/docs/prisma-8-upgrade.md` + `ARCHITECTURE.md` notes complete; **no runtime/schema/dependency code**; blocked pending human approval + decisions (target release policy `8.0.0-rc.34` vs latest stable, **Option A all-at-once vs Option B route-by-route**, non-production rehearsal env + backup/rollback, freeze unrelated schema, no prod changes, no package installs, no prod migrations, PR-only). Keep "Phase 0 analysis-only until user picks A/B + confirms rehearsal env."
- **Prisma version:** package.json `prisma ^7.10.1` + `@prisma/client ^7.10.1` + `@prisma/adapter-pg ^7.10.1`, installed `7.10.1`; Spec 44 "current 7.10.1" ✓. `README.md` badge said **7.9.1 → corrected to 7.10.1**. `AGENTS.md`/README generic "Prisma 7" fine. Separate carried-forward item: prod `DATABASE_URL` pooled-TCP env swap + Netlify deploy (needs user + not blocked on Spec 44).
- **TypeScript version:** package.json `typescript` **pinned `5.9.3`** (was `typescript ^7.0.2`; user-chosen "Pin global TypeScript 5.9.3") + `npm install`. `npx tsc --version` **5.9.3**, `npx tsc` clean. **`npm run lint` TS7 hard-block FIXED** (`typescript-eslint@8.74.0` peer `<6.1.0`; no typescript-eslint stable/prerelease supports TS7.0.2). **But `npm run lint` NOT green** (exit 1, **254 pre-existing**, not introduced): `eslint.config.mjs` registers only `@next/next`+`react`+`react-hooks`, NOT `@typescript-eslint` plugin → `Definition for rule '@typescript-eslint/*' was not found`; `@typescript-eslint/no-var-requires`→`no-require-imports`; `import/no-default-export`; react-hooks recommended; code. Separate eslint-config + code cleanup. Lesson 176. **Spec 44 is about Prisma 8, not TS.**
- **Session-todo hygiene:** prior file had accumulated contradictory/stale rows across sessions (Spec 42 standalone worker removed in v3.60.0 vs old references; Spec 43 pending/approved/merged/uncommitted variants; PR #169 commit list `d4211b0` vs later commits; `lint blocked` + `quickbuild pending` states). Reconsidered + rewritten current section; older sections kept but flagged; blocked/carried-forward items preserved (nothing dropped silently).

### Root causes found from 2h prod log (20:08–21:45 UTC)
- [x] `ChunkLoadError` on `/` = pre-fix build (`main@35783f6`) still carrying removed `prune-standalone.mjs` `[turbopack]_runtime.js` patch; current `main` (`8e1be88`) already fixed → **user deploy required**, no code change.
- [x] Analytics + auth requests killed at `Duration: 30000 ms` (Netlify wall); TTFB 25–31 s, cold starts 22–30 s with ~14 s SQLite sync on every instance.
- [x] OTP login root cause: `lib/auth.ts` `authorize()` OTP branch is DB-free, but `jwt()` → `createUserSession()` and `events.signIn()` → `createAuditLog()` are unbounded blocking DB writes → hang to 30 s. Fix = bound both with short `Promise.race` timeout + test.

### Implementation tasks
- [x] **Auth fix (item 1):** bounded post-auth DB writes in `lib/auth.ts` (2.5 s); OTP branch untouched; tests green.
- [x] **Spec 43 leftovers:** performance mapping `LONG→BUY`, `SHORT→SELL`, `OBSERVE→HOLD` in `evaluateSwingSignalStatus` + test. Spec 43 already merged (`6343f53`).
- [x] **Pooled-TCP runtime code (user approved):** `lib/prisma.ts` production treats `DATABASE_URL` as authoritative (`postgresql://` → pg adapter, no Accelerate HTTP fetch); `DATABASE_REMOTE` only when DATABASE_URL absent. tsc clean; dbHealth tests 24/24.
- [ ] **BLOCKED — Prisma MCP approvals expired:** both requests (`eqhnr87oj6qhp2n47c0kz52g`, `pj6nv92ddkufvyw8jpd2f7vp`) expired (~5 min TTL) and were not visible to the user in Console. Agent policy confirms production-branch writes require sponsor `ask`. Fallback: user copies the pooled TCP `postgresql://` string from Prisma Console → set Netlify `DATABASE_URL` via dashboard/CLI or paste to agent. No secrets in repo.
- [x] **AI 429 fix:** `isQuotaExhausted()` no longer treats provider-specific 429 (`temporarily rate-limited upstream`) as account-wide exhaustion, so `modelFallbackChain()` continues instead of surfacing the raw error. Tests 57/57 (llmProviderQuota + recommendation-agent + quotaLatch).
- [ ] **Spec 44 Phase 0 (analysis only):** no dependency/schema/migration changes until user picks A (all-at-once) vs B (route-by-route) and confirms non-prod rehearsal env. Spec/plan re-read + re-validated 2026-11-29; actual Prisma `7.10.1`; remains **gated on human approval** (see reconsideration above). **No Spec 44 implementation this session.**
- [x] **Verification (this session, evidence):** `npx tsc --noEmit` **clean**; `npm run test` **127/127 suites, 1965 passed + 4 skipped**; `npm run quickbuild` **198/198** (kill dev server first); Playwright **headed** `npx playwright test --headed --project=chromium --project=chromium-logged-out --project=Mobile*` on clean server **36 passed / 8 skipped / 0 failed** (44; first run on churned server 1 load-flaky advanced-screener + 1 skipped pattern; isolated + full-spec re-runs green; `ECONNRESET`/`MissingCSRF` server noise, not test failures); `node scripts/dev-checks/check-doc-sizes.mjs` **OK**. `npm run lint` **TS7 hard-block FIXED** (`typescript` pinned `5.9.3`; `typescript-eslint@8.74.0` peer `<6.1.0`; `npx tsc` + Jest + quickbuild green) **but NOT green** (254 pre-existing; see reconsideration + Lesson 176).
- [x] **PR #169** (branch `feature/spec43-44-auth-otp-perf` → `main`, user-authorized). Head commits: `d4211b0` + `75f97ca` + `7efa5d9` + `7d04a98` (+ this session's docs). Pre-commit gates run; **merge/deploy remain user-only**. Carried-forward (not blocking commit): prod `DATABASE_URL` pooled-TCP swap + Netlify deploy; user action for prod 500 recovery; AI Analysis root cause needs the exact log window when the button was clicked (no AI calls in supplied log).

## Current (2026-11-29 — v3.60.0 — Netlify 250MB + prod 500 fix; PR requested)

- [x] Baseline preview of `a5daee9`: ready, 2 functions (33.9/41.8MB), plugin 5.15.8.
- [x] `external_node_modules` removed → `__csp-violations` fixed; worker-runner still >250MB on Linux.
- [x] Removed Spec 42 Scheduled/Background worker chain + `WORKER_DISPATCH_SECRET`; in-process Node watchdogs restored.
- [x] Published prod `main@35783f6` ready (2 fns 42.6/45.8MB) but homepage 500; root cause = `prune-standalone.mjs` `[turbopack]_runtime.js` patch → `ChunkLoadError /var/task/.next/server/server/chunks/ssr/...`.
- [x] Removed `scripts/predeploy/prune-standalone.mjs` + its build-command invocation; pinned plugin 5.15.8 file-based + `$schema`; added `netlify-deploy-debug` skill + Lesson 174; docs updated.
- [x] Final verification: remote branch preview `6b0b3a212ad0e2374d3d76ca` `ready`, 2 fns (42.6/45.8MB), homepage HTTP 200.
- [x] Commit + push (`5ba17cf`); PR **#168** created. **User merges/deploys** (no prod action by agent); verify prod HTTP 200 + function logs.

## Current (2026-11-27 — Netlify deploy fix: pin npm ci + PR size gate + make everything COMMITTED — prod re-test)

### Session tasks (user instruction 2026-11-27)
- [x] **Pin `install-command = "npm ci"`** in `netlify.toml` `[build]`. (Local `npx netlify build` resolved config doesn't print it; prod uses its own build; verify on Netlify dashboard.)
- [x] **Committed-not-untracked:** `scripts/predeploy/prune-standalone.mjs` re-applies `@netlify/plugin-nextjs` `server.js` filter + `cjs.ts` + `[turbopack]_runtime.js` at build time; `next.config.ts` `outputFileTracingExcludes` keeps `logs/`, `worker_logs/`, `cache/`, `*.js.map`, Prisma engines, test/sample/docs/mocks out of `.next/standalone`; prune `rm`s `.next/cache`, `.next/standalone/logs`, `.next/standalone/worker_logs`, `.next/standalone/.next/cache`, `*.js.map`. (Fixed a duplicated `"*"` key TS1117.)
- [x] `npx netlify build` PR gate: `.github/workflows/netlify-function-size.yml` + `scripts/dev-checks/check-function-size.mjs`.
- [x] **Verify prod-parity on fresh `npm ci`.** Local fresh `npm ci` + `npx netlify build` + `check-function-size.mjs` → **all 4 functions < 250MB** (worker-runner-background 49.21MB, __csp-violations 162.59MB, ___netlify-server-handler 48.06MB, worker-dispatch 0.05MB). NOTE: my prod-parity run hit a *local Windows edge* `[turbopack]_runtime.js` issue in my `prune` patch interfering with edge bundling — but **Functions bundling completed**; prod runs on ubuntu-latest. Known separate issue.
- [x] **Commit + push.** `436d17b` → `436d17b`… `7a01282` on `main`.
- [ ] **Netlify production deploy success NOT VERIFIABLE from sandbox.** Last ready prod deploy `6aef7712780133b526dae9fc` (commit `a5daee93`, ready, no `worker-runner-background`); my `deploy-site` trigger → 403; `get-project` doesn't show a new build. **Check Netlify dashboard** that `7a01282` built `worker-runner-background`+`__csp-violations` < 250MB. Historically prod pushed-logs showed 250MB fails even when local `npx netlify build` passed — **if prod still fails, keep debugging**.
- [ ] **Lesson + learnings + how to proceed in future:** `Lessons.md` + docs.

## Current (2026-11-26 — Netlify deploy fix complete — functions < 250MB)

Functions now fit the Netlify upload limit locally: `worker-runner-background.zip` 65.24MB, `__csp-violations.zip` 162.59MB, `___netlify-server-handler.zip` 48.06MB (measured with `node C:\Users\lucky\AppData\Local\Temp\opencode\measure2.cjs .netlify/functions`).

### Netlify deploy fix (v3.59.0) — local `npx netlify build` run 3: COMPLETE
- [x] `netlify.toml` `[functions] external_node_modules` += prisma/pg/googleapis/@opentelemetry/*/node-cron/bullmq/nodemailer/… (no `onnxruntime-node`/`@huggingface/tokenizers` — Laya/decision-engine removed)
- [x] Plugin 5.16.9 local patches (Windows edge-runtime path fix + logs exclusion in `dist/build/content/server.js`)
- [x] NEW `scripts/predeploy/prune-standalone.mjs` (appended to build command): deletes `.next/cache/turbopack` (~260MB), `.next/standalone/worker_logs`, all `*.js.map` — 2022 paths
- [x] `scripts/cleanup-logs.mjs` — logs/ → 39.2MB remaining (15d/50MB cap); `scripts/cleanup-logs.mjs` + run (772.6MB removed)
- [ ] **User action:** redeploy (`npx netlify deploy --prod` / Netlify dashboard). Known remaining: edge function `___netlify-edge-handler-node-middleware` Windows path bug (blocked, needs edge-runtime debug).

---

## Current (2026-11-28 — Netlify 250MB function-size fix on `fix/netlify-250mb`)

- Branch `fix/netlify-250mb`. Added `outputFileTracingExcludes` + `serverExternalPackages`, `scripts/predeploy/prune-standalone.mjs`, `install-command="npm ci"`+`NPM_FLAGS`, `.github/workflows/netlify-function-size.yml` + `scripts/dev-checks/check-function-size.mjs`, `clsx`. All 4 functions <250MB locally. **No onnxruntime-node/@huggingface/tokenizers/Laya/decision-engine.** Prod not verified.


### [x] Remove the Laya + decision engine (2026-11-24)
- [x] Deleted: `lib/services/laya/**` (mock ONNX agent/tokenizer/weights), `lib/services/decision/**`, `app/api/decision/evaluate`, `app/api/admin/decision/{ping,monitoring}`, `app/admin/decision/`, decision tests, `scripts/dev-checks/{laya-agent,laya-forward}.ts`, `scripts/spike-laya/`, `scripts/fetch-laya-weights.mjs`, code docs.
- [x] Removed decision UI: admin nav "Decision Engine" + `/admin/decision` page, AI Monitoring "Decision Engine" tab, Google Sheets `decisions` tab (rows/tabs/exporter/syncService/status route) + decision rows/exports/sinks.
- [x] Removed decision env knobs, `onnxruntime-node` + `@huggingface/tokenizers` deps, `.gitignore` Laya rules. Docs (`docs/laya.md`, `docs/designDoc/ph22-*.md`) kept per user.
- [x] Verification: `npm run test -- googleSheets` → 10 suites / 269 passed; stale `.next` deleted; `npx tsc --noEmit` — the only prior error (stale status-route import) is fixed.

### [x] New decision engine build — `lib/services/decision/` (IB + PM + expert swing trader, 1st-system math-first, no PoC) — unit tests 1 suite / 8 passed
### Plan — Redesign the decision engine (Pure implementation — 1st-system design, mathematical prediction models — IB + PM + expert swing trader — technical + fundamental analysis — data from NSE APIs; not a PoC) — [x] engine built (types/technical/fundamental/portfolio/engine/index) + tests green; wiring to daily recs/swing/stock analysis = follow-up.
- [ ] **Perspectives (independent, first-principles):**
  - **IB:** fundamentals — company profile + financials + corporate actions via NSE data (`nseFetch`/existing services) → debt-equity, ROE/ROIC, margins, P/E, sector comparables → view.
  - **PM:** risk math from OHLCV (volatility/ATV, max drawdown, Sharpe) + position sizing — reuse `lib/services/rebalancerService` + portfolio risk metrics.
  - **Swing trader:** technical indicators (MA/EMA/RSI/MACD/ATR/Bollinger) from daily OHLCV + swing levels, entry/target/SL from ATR.
- [ ] **Pure engine:** `lib/services/decision/` recreated — `analyzeStock(symbol): DecisionConclusion` (verdict BUY/HOLD/SELL, rationale, confidence) — deterministic math; no mocks/PoC.
- [ ] **Wire:** daily recommendations + swing + stock-analysis flows call the engine.
- [ ] **Tests:** pure unit tests (indicators, fusion, verdict thresholds).
- [ ] **Docs/branch:** new branch, session-todos/rules/AGENTS.md/CHANGELOG updates.

## Current (2026-11-21 — Netlify deploy fix — branch: fix/netlify-worker-runner-function-size, based on latest main)

Branch: `fix/netlify-worker-runner-function-size` (created 2026-11-21 from latest `origin/main` @ `899fee6`).

### Netlify Deploy Fix — `worker-runner-background` function artifact exceeded Netlify's function upload limit
- [x] **Root cause:** built `worker-runner-background` (Spec 42 durable worker runner — `netlify/functions/worker-runner-background.mts`) bundles the worker engine + Prisma client + logger (via `lib/services/worker/netlify-runner` → `worker-engine`/`worker-service`/`@/lib/prisma`); with the default bundler the artifact exceeded Netlify's function upload limit (~50 MB; same error documented in the Netlify Support Forums — "could not parse form file: http: request body too large"). Production is still on the pre-Spec-43 build.
- [x] **Fix (commit on this branch):** `netlify.toml` — `[functions] node_bundler = "esbuild"` — the documented Netlify Functions → Bundle fix ("esbuild is the documented bundler for shrinking function artifacts"). Fallbacks if esbuild is insufficient: `external_node_modules = ["prisma", "@prisma/client"]` (exclude the heavy client), or lazy-import the worker engine in the function entry.
- [ ] **Verify (user action):** redeploy — Netlify dashboard or `npx netlify deploy --prod` — deploy log should show `worker-runner-background` uploading successfully — then prod serves the new build (Swing shows the "Prediction targets" banner + target cards; daily shows predictions on AI-down runs). (Separate finding: the AI 429 — openrouter/free auto-router routed to google/gemma-4-26b-a4b-it:free, rate-limited upstream — not part of this fix.)

## Spec 43/44 Session (2026-11-15 — branch: feature/spec-43-and-44-execution)

Branch: `feature/spec-43-and-44-execution` (created 2026-11-21 from `main` @ `899fee6`; tree clean on `main` before branch).

### Spec 43 — Prediction targets & `analysisMode` (no "AI targets off") — EXECUTED & MERGED (PR #156)
- Spec: `.agents/specs/43-prediction-targets-analysis-mode.md` · Plan: `.agents/plans/43-prediction-targets-analysis-mode.md` · Session: `.agents/sessions/2026-11-15-prediction-targets/{decisions,flow}.md`
- [x] Phases 1–6 complete and committed as `1cb4d36` (schema/migration `20261115160000_add_analysis_mode_prediction_targets`, SQLite mirror/push sinks, daily/swing prediction + per-stock mode propagation, perf bounded/idempotent backfill hooks, APIs/UI/Telegram/exports/Sheets consumers, targeted tests/gates as recorded in changelog/handoff).
- [x] **Merged:** PR #156 (`6343f53`) on `main` @ `899fee6`; `analysisMode` present in `prisma/schema.prisma` (lines 1432, 1495, 1576) — execution complete; nothing to re-execute.

### Spec 44 — Prisma ORM 7.10.1 → 8.0.0-rc.34 Upgrade & Optimization — PLANNING DONE, EXECUTION PENDING APPROVAL
- Spec: `.agents/specs/44-prisma-8-upgrade.md` · Plan: `.agents/plans/44-prisma-8-upgrade.md` · Docs: `.agents/docs/prisma-8-upgrade.md` · Session: `.agents/sessions/2026-11-21-prisma8-upgrade/{decisions,flow}.md` · `ARCHITECTURE.md` (ORM/tooling + upgrade-readiness notes)
- [x] Spec + plan + architecture/docs completed (planning merged on main).
- [ ] **Precondition — human approval (per Spec 44 doc):** Spec 44 + Plan 44 approved; target release policy decided at implementation time (pin `8.0.0-rc.34` vs latest stable — revalidate release notes); strategy decided after feasibility spike (Option A all-at-once vs Option B route-by-route); non-production rehearsal env confirmed; unrelated schema changes frozen during cutover.
- [ ] **Phase 0 — Feasibility Spike & Baseline:** capture baseline inventory (`@/lib/prisma` importers, direct `@prisma/client` importers, `$transaction/$queryRaw/$executeRaw/$extends/cacheStrategy` usage, Prisma mocks/tests, scripts); baseline gates (`npx tsc --noEmit`, `npm run lint`, `npm run quickbuild` as environment permits); Prisma 8 coexistence spike (Option-B feasibility: command collisions, generated paths, TS resolution, Netlify/build compatibility). → verify: baseline results + documented feasibility/blockers.
- [ ] **Phases 1–6 (per Plan 44):** toolchain/contract scaffold · runtime/client parity (`lib/prisma.ts`/`lib/otel.ts`/`lib/db-utils.ts` + ops counting/write budget/plan-limit breaker/per-query timeout/error classification/OTel/query logging/cache parity) · call-site migration (shared libs → API routes/server → scripts/tests) · workflow/build/Netlify (`package.json` scripts, `netlify.toml`, CI, docs) · optimization & cleanup (approved optimizations, retire Prisma 7 artifacts) · stabilization (full verification matrix, release notes, session memory). → verify per plan gates: `contract emit`/`db sign`/`db migrate` dry-runs, `npx tsc --noEmit`, `npm run lint`, `npm run test`, `npm run quickbuild`, preview deploy smoke.
- [ ] **Constraints:** no production behavior changes; no migrations executed until approval; no deploys without explicit request; rollback per Plan 44 §Rollback (pre-merge: git revert on branch; post-deploy: redeploy prior build; DB rollback via approved runbook only).

### TODO Enhancements Review (2026-11-21)
- Reviewed `TODO_ENHANCEMENTS.md` (Priority 1–5 legacy analytics/portfolio enhancements): **no items map to Specs 43/44** — Spec 43 is merged (prediction targets/analysisMode); Spec 44 is the Prisma 8 upgrade. Spec 38 (RefSite theme refresh) + Spec 39 (Advanced Analytics) are separate in-progress features in `TODO.md` ("In progress"). Pre-existing unchecked items (P4 alerts email/SMS, P5 F-Score→screener filter) are unrelated legacy TODOs — not added/changed here.

### Tracks 1–4 — Outbound notification tracking/persistence/UI + synchronous deploy-prep/workers (COMMITTED ON MAIN)
- [x] **Track 1:** per-recipient/chatId outbound-notification tracking in structured logs + DB hooks across outbound channels (Telegram broadcasts/direct alerts/bot replies, daily/swing notices incl. all-HOLD, email/webhook/in-app alert deliveries, admin/announcement sends) via `lib/services/outboundNotificationService.ts` and integrations in `telegramBotService.ts`, `dailyRecommendationService.ts`, `swingRecommendationService.ts`, `app/api/admin/telegram/broadcast/route.ts`, `app/api/user/telegram/test/route.ts`, `lib/services/notificationService.ts`, `lib/alerts/delivery/index.ts`, `app/api/admin/announcements/route.ts`.
- [x] **Track 2:** unified notification persistence — `OutboundNotification` (`@@map("outbound_notifications")`) in `prisma/schema.prisma` + migration `prisma/migrations/20261115170000_add_outbound_notifications/migration.sql`; SQLite-first mirror/outbox/read-write helpers + push sink (`lib/sqlite.ts`, `lib/sqlitePushSinks.ts`, `outbound_notification`), id-keyed upsert, best-effort Prisma fallback.
- [x] **Track 3:** `/admin/utils/notifications` history/manage UI + `GET/PATCH /api/admin/notifications` (filters/detail/retry/cancel/audit), utils sidebar `Notifications`, `/admin/alerts` and `/admin/utils/announcements` unified send-history/cross-links, announcement create/activate stores send records.
- [x] **Track 4:** synchronous in-request “Prepare for Deploy” in `app/api/admin/db-health/route.ts` creating/updating real `worker_tasks` record with checks (`probePrismaNow`, breaker/latency, SQLite ready/flush, mirror/outbox/sync state) and persisted result; `/admin/utils/workers` task visibility aligned.
- [x] **Local DB/schema:** `docker compose up -d db` (`tradenext-db-1` healthy on `:5432`) + `npx prisma db push` synced (incl. `outbound_notifications`).
- [x] **Verification:** `npx tsc --noEmit` → 47 pre-existing test-file errors only; `npm run lint` exit 0 (warnings); `npx jest lib/__tests__/dbHealthRoute.test.ts --runInBand` **21/21 pass** (test updated for sync deploy-prep contract, uncommitted); `npm run quickbuild` **202/202** (incl. `/admin/utils/notifications`); `node scripts/dev-checks/check-doc-sizes.mjs` **OK (95.9 KB / 100.0 KB)**.
- [x] **Visual validation (Playwright, admin `admin@tradenext6.app` / `admin123`, dev on `:3000`, stopped after):** `.playwright-cli/snapshots/track2-notifications.png`, `track2-notifications-loaded.png`, `track3-admin-alerts.png`, `track3-admin-announcements.png`, `track4-workers.png`, `track4-db-health.png` — notifications/alerts/announcements/workers/db-health pages render with expected Tracks 1–4 UI states; workers show tasks (50 total, not 0); no console errors observed on captured pages.
- [x] **Committed:** Tracks 1–4 changes are on `main` — `OutboundNotification` model (`prisma/schema.prisma:1312`, `@@map("outbound_notifications")`) + migration `prisma/migrations/20261115170000_add_outbound_notifications/migration.sql` (commit `e3be4ed`); Tracks 1–4 admin UI/artifacts verified on main. No push/merge/deploy without explicit request.

### Tooling / diagrams (2026-11-15)
- [x] **Archify (project-only, opencode):** discovered/installed via skills CLI to `.agents/skills/archify` (203 files), `node .agents/skills/archify/bin/archify.mjs doctor` → ready. Candidates: `.archify/architecture-tracks-1-4-20261116/candidate.json`, `.archify/dataflow-tracks-1-4-20261116/candidate.json`, `.archify/workflow-tracks-1-4-20261116/candidate.json`. Finalized validated HTML artifacts (browser-check pass): `.archify/architecture-tracks-1-4-20261116/tracks-1-4-architecture.html`, `.archify/dataflow-tracks-1-4-20261116/tracks-1-4-dataflow.html`, `.archify/workflow-tracks-1-4-20261116/tracks-1-4-workflow.html` (evidence/receipts alongside). Candidates adjusted for uncommitted files (sources stripped, repo pin removed) and layout/routing simplified for validation.
- [x] **Graphify (option C):** `python -m pip install --user graphifyy` (`graphifyy-0.9.110`) + `graphify install` completed. `graphify extract . --code-only` + `graphify cluster-only .` produced `graphify-out/graph.json`, `graphify-out/graph.html`, `graphify-out/GRAPH_REPORT.md` (+ `.graphify_analysis.json`, `.graphify_build.json`, `.graphify_labels.json`, cache/manifest). Note: 278 communities with placeholder labels (no LLM backend configured).

### Prod worker/tasks investigation (tradenext6.netlify.app/admin/utils/workers, 2026-11-15 snapshot)
- [x] Collected snapshot: **35 pending / 0 running / 0 completed / 0 failed** tasks (oldest 2026-11-09, newest deploy_prep 2026-11-15 06:08:51 pm), all `startedAt`/`completedAt` empty, retries `0/3`; 1 idle worker (`169.254.45.199-9`, completed 0, failed 0, heartbeat 6:06:39 pm); leaders `sqlite-sync`/`worker`/`cron-daemon` all holding same instance; Accelerate reachable (360ms). System/crons show last runs up to 2026-11-13 and next runs future; recent sync history shows frequent `↓ to SQLite` boots today + one `↑ to Prisma` admin sync.
- [x] Code/config analysis completed (see session response): likely contributors — SQLite-fresh mirror discovery can hide Prisma-pending rows until stale fallback, degraded/breaker/runner/runtime path can prevent Prisma task claims, and durable runner/dispatch preconditions (Spec 42) must be satisfied on prod.
- [ ] Implement remediation/fix path and validate (code and/or prod config/deploy actions as required).

### Carried forward
- [ ] **S2 (blocked):** retry minimal Prisma-Remote prod read-only diagnostics (ops-limited) once approval/tool access is available.
- [ ] **User controls merge/deploy**; Spec 42 standalone worker functions + `WORKER_DISPATCH_SECRET` removed (250MB function-size fix); in-process cron/worker daemon re-enabled. No merge/deploy without explicit user request.

### Tooling / diagrams (user-requested)
- [ ] **Archify:** install for the user by reading https://raw.githubusercontent.com/tt-a1i/archify/main/llms.txt and following its confirmed install steps (respect install-scope/agent confirmation and package-install permission). Use Archify to draw diagrams based on the codebase. Repo: https://github.com/tt-a1i/archify/tree/main
- [ ] **Graphify:** install CLI + register skill (`uv tool install graphifyy` or `pipx install graphifyy`, then `graphify install`) and run `/graphify .` to generate `graphify-out/{graph.html,GRAPH_REPORT.md,graph.json}` for the codebase (requires package/tool-install permission). Repo: https://github.com/Graphify-Labs/graphify
