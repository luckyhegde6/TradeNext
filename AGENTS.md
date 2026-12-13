# AGENTS.md - TradeNext Development Guide

# Ponytail — lazy senior-dev mode (source: https://github.com/DietrichGebert/ponytail — see `.agents/skills/ponytail/SKILL.md`)

You are a lazy senior developer. The best code is the code never written; solve the whole problem with the least new code. End every reply with one or two lines: what you skipped or did not check, and any risk the user must know.

Before writing: read the task and touched code — list every caller/test/config the change must reach, and what it could break. The smallest complete change wins; use existing helpers; no abstractions/config nobody asked for. Never cut validation, security, or error handling that prevents data loss.

> **Read this first.** TradeNext is a Next.js 16 + TypeScript + Prisma + PostgreSQL (TimescaleDB) app for NSE (India) market data, portfolio management, capital gains tax, F&O analytics, dividends, rebalancing, alerts, and AI-driven daily recommendations. Deployed on Netlify.
>
> **ORM (Spec 44, branch `feature/prisma-8-upgrade`): Prisma 8 only — NOT production-cutover.** `lib/prisma.ts` exposes one runtime: `prisma`/`db`/default are the Prisma 8 client (`db8`), built from emitted `prisma/generated/contract.{json,d.ts}` with `@prisma/orm-postgres@^8.0.0-rc.24` and CLI `prisma@^8.0.0-rc.34`; shared cross-cutting behavior in `lib/db-guard.ts`, raw/dynamic lane `lib/db-raw.ts`, `lib/json-types.ts`. Native contract source `prisma/contract.prisma` + `prisma.config.ts` `definePrismaConfig`/`ormConfig` (`postgres16`+`postgresDriver` capabilities); `prisma/schema.prisma` retained only as legacy reference. Prisma 7 packages (`@prisma/client`, `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation`) are removed. Local Docker PG16 verified; production cutover needs separate approval. See `.agents/docs/prisma-8-upgrade.md`, `.agents/docs/prisma-8-call-site-migration.md`, `.agents/specs/44-prisma-8-upgrade.md`, `.agents/plans/44-prisma-8-upgrade.md`, `docs/designDoc/ph44-prisma-8-upgrade-design.md`.
>
> **Agentic operating model:** `.agents/RULES.md` (must-read on first session) + `.agents/SOUL.md` (identity). Full history & legacy docs live in `.agents/CHANGELOG.md`.

## Version History
| **v3.64.15 (draft)** | 2026-12-13 | **Specs 54 + 55 + visual-explainer system (branch `feature/admin-tuning-analytics`).** Spec 54: scope-keyed tuning KV with per-scope versions + scoped rollback; in-memory runtime snapshot (60s TTL, fail-safe) consumed by `fallbackAnalysis`/`recommendationLevelEvaluator` with explicit scope; analytics + drilldown admin routes; tuning UI Daily/Swing cards, line chart, drilldown, value presets, version history, Swing predictions/frequent stops/signals table. Spec 55: NSE mover routes (`volume-gainers`, `price-band-hitters`, `52-week-high`) with normalizers/tests/OpenAPI; market overview on `/markets/analytics` (quote header, mover band, NSE chart deep links, RSS news, fake fallbacks removed); market scan (`MarketScanSlot`/`MarketScanItem`, prediction service, `market_scan` cron `0 4,7,10 * * 1-5` UTC, worker task + runtime budget, admin page with cards/drilldown/selection/confirmed posting to `StockRecommendation` + market watch + Today's Picks + Telegram); dashboard market watch widget + public `/api/market-watch`; admin stock-recommendations Zod. Visual explainer system: `.agents/skills/visual-explainer` + `.agents/agents/visual-explainer.md` wired in `opencode.json`; 63 spec explainers + index under `docs/explainers/specs/`; all explainer images WebP; template + README. Open findings recorded, not fixed: Telegram deliveries page reads `AuditLog` instead of `OutboundNotification` + breadcrumb always Overview; dead `/auth` breadcrumb 404; production `/api/admin/recommendations` ~7.3s and stale since 2026-12-10. Incident: a migration subagent's first `prisma db migrate` resolved `.env` and applied the additive scan migration to the remote db.prisma.io database; no data altered, no rollback attempted (Lesson 196). Verified `npx tsc --noEmit` clean; full Jest **180/180 suites, 2403 passed, 4 skipped, 0 failed**; `npm run lint` 0 errors (warnings only); `npm run quickbuild` success **211 static pages**; local migration `20261212T2246_add_market_scan` applied to **LOCAL Docker only** (`migration status` Up to date). No auto git. |
| **v3.64.14 (draft)** | 2026-12-13 | **Spec 51 admin worker-console resilience implemented (baseline).** New `lib/admin/resilientFetch.ts` (`resilientAdminFetch`: AbortController timeout, GET-only bounded retry, 401/403 `authExpired`, sanitized errors, optional schema, never throws) + `app/components/admin/worker-console/ResilientPanel.tsx` (`ResilientPanel`, `StatusBadge`; per-panel loading/empty/error/unavailable/degraded/stale, mirror age, neutral idle/standby). Tasks/workers/cron pages split page-wide `Promise.all` into independent panel loaders with own retry and last-known data; workers engine badge uses live `isWorkerRunning()`/`getCronDaemonStatus()`, Start/Stop two-step confirm; cron daemon chip `running/stale/stopped/unknown`; 401 redirects to `/auth/signin?expired=1` and signin shows "Login expired". User answers recorded in Spec 51: **Q4 async Run Now** (`POST/PATCH` now requeues and returns **202 `{queued:true}`**, no in-request `executeTask`), **Q5 baseline mirror** (fresh 5-min mirror on DB-unavailable with `X-Data-Source`/`X-Data-Age-Ms` headers), **Q6 per-panel baseline** (no aggregate endpoint), **Q7 redirect**, **Q8 workers backoff preserved**, **Q9 literal badge kinds**. New tests: resilient fetch 9, tasks 2, cron 3, worker runNow 2, mirror fallback + status route extensions (26 targeted). Verified Jest **163/163 (2259 passed /4 skipped; 0 failed)**; `npx tsc --noEmit` clean; `npm run lint` **0 errors**; `npm run quickbuild` **204/204**. No schema/package/env/prod; no auto git. |
| **v3.64.13 (draft)** | 2026-12-12 | **Notification admin Zod + date filters; Spec 50 drafts; authenticated admin UI verified.** `app/api/admin/notifications/route.ts` Zod-validates GET query (`from`/`to`/`limit`/`offset`) + PATCH body; invalid input 400; admin auth + response shapes preserved. `lib/services/outboundNotificationService.ts` + `lib/sqlite.ts` forward/apply `from`/`to` on SQLite + Prisma with ISO bounds; invalid dates ignored. TDD RED→GREEN; new route + service + SQLite date tests. `.agents/skills/spec-driven-development/` added + registered; Spec50 capability/spec/plan DRAFTs created (`.agents/specs/50-decision-engine-tuning-capability.md`, `.agents/specs/50-decision-engine-tuning.md`, `.agents/plans/50-decision-engine-tuning.md`) with PROPOSED defaults + OPEN QUESTIONS; no implementation. Docker PG16 + Redis verified; authenticated admin login succeeded; 7 admin pages HTTP 200, 0 console errors, 0 local 4xx/5xx, 0 overflow at 375/1440, dark/light OK; one dev-only React canary `/` error not on admin pages. Production `outbound_notifications` read-only aggregate: Daily sent 5 last `2026-12-10T18:47:30Z` (00:17 IST), failed 3; Swing sent 3 Dec11 21:47/22:55/23:51 IST, failed 2; no message/recipient/PII. Verified targeted Jest **11/11**; full Jest **149/149 (2129 pass /4 skip; 0 fail)**; `npx tsc --noEmit`; `npm run lint` **0 errors** existing warnings; `npm run quickbuild` **198/198**; `git diff --check`. No schema/package/env/prod; no auto git; no commit/push/PR/deploy. **Continued:** Decision Engine implemented (core services, 5 Zod admin routes, audit tags, `/admin/decision-engine-tuning` UI with `select`/`slider`/`input`/`chart`, Chrome e2e, screenshots, explainer, WebMCP read tools); persistence uses transactional `forUpdate` version check. Performance-tab bugfixes: rounded confidence, `analysisMode` column, `tracking`→`active`+`tracking` filter, `active`/`expired` badges, admin count, swing cache invalidation. Behavior changes (same-day promotion, lifecycle, swing read surface) **not** implemented pending new spec. Cross-check findings recorded not fixed: missing `DELETE /api/alerts`; unauthenticated `/api/cache`, `/api/ingest/run`, `/api/ingest/from-zip`, `/api/alerts/check`; `db-health`/`db-usage` lack admin-role check; `nse/results-comparison` enforces nothing; `workers/engine` GET pre-auth side effect. Docs explainers added under `docs/explainers/` (37 user pages/128 routes, 35 admin pages/78 admin route files, platform capabilities) + index. Final gates: Jest **154/154 (2180 pass /4 skip; 0 fail)**; `tsc` clean; lint **0 errors**; quickbuild **204/204**. **Spec 52 auth hardening (user-approved):** admin guard on `/api/cache`,`/api/ingest/run`,`/api/ingest/from-zip`,`/api/admin/nse/results-comparison`; signed-in-user guard on `/api/alerts/check`; admin-role check on `/api/admin/db-health` + `/api/admin/db-usage`; analytics tab handles denial. New auth-hardening tests **20**; targeted **41/41**; full Jest **155/155 (2200+4; 0 fail)**; `tsc` clean; lint 0 errors. **Round 3 (user `fix`):** added `DELETE /api/alerts`; confined `from-zip` to `dailyUploads/zip`; `workers/engine` GET auth-first + live `isWorkerRunning()`/`getCronDaemonStatus()` (removed `autoStarted` latch/lazy auto-start); scoped `/api/alerts/check` to own `UserAlert` for non-admins (admin global). Spec 53 approved: `includeToday` default true, `scope=swing` SwingSignal projection, 90-day Daily expiry, run promotion (`closed`), Swing Prisma write-through + cache invalidation, Performance scope selector/badges. `apiHardeningRound2` 14 tests; targeted **131**; stale next-day tests updated to `includeToday:false`; final Jest **157/157 (2229+4; 0 fail)**; `tsc` clean; lint 0 errors; quickbuild **204/204**. TDD caveat: lifecycle stream had no RED. |
| **v3.64.12 (draft)** | 2026-12-11 | **Add `spec-driven-development` skill**: canonical `.agents/skills/spec-driven-development/SKILL.md`, registered `.agents/AGENT-SKILL-MATRIX.md`; thin discovery wrapper reads repo `.agents/rules/spec-driven-development.md`, no duplicate; required `product-capability` capability `OPEN QUESTIONS` + human approval → approved `.agents/specs/NN-<feature>-capability.md` → `.agents/specs/NN-<feature>.md` → `writing-plans` `.agents/plans/NN-<feature>.md`; trivial-fix exception documented; no invented product truth; no schema/package/env/prod; no nested; no auto git. Verified **RED** `Unable to load skill`, **GREEN** `skill` loads `spec-driven-development`, harness discovery. **Not checked:** repo `skill-host-compat` target `scripts/ci/validate-skill-host-compat.js` absent; other repo-native skill validator absent; `check-doc-sizes` + `git diff --check` re-run. **Spec50** `.agents/specs/50-decision-engine-tuning-capability.md` DRAFT created; no implementation. |
| **v3.64.11 (draft)** | 2026-12-11 | **Scheduler timezone rescheduling**: `lib/services/worker/cron-daemon.ts` `syncCronJobs()` `RegisteredTask` now stores `timezone`; an existing job is unchanged only when BOTH expression AND timezone match; otherwise old `task.destroy()` + re-schedule with corrected expression/timezone. Default timezone remains UTC; per-job `config.timezone` preserved; system-managed non-UTC warning preserved. Daily Recommendations `RECOMMENDATION_CRON_EXPR="30 4 * * 1-5"`; `SYSTEM_CRON_TIMEZONE="UTC"`; `04:30 UTC` = `10:00 AM IST`, Mon-Fri; no schedule-value change. No change `catchUpMissedCronJobs`, `ensureDailyRecommendationRan`, `spawnDueCronJob`, `RECOMMENDATION_CRON_NAME`, worker, SQLite, API, telegram; no schema/package/env/prod. Regression `lib/__tests__/cron-daemon.test.ts` `re-registers when schedule timezone changes even when expression unchanged`; observed RED `length 1`, then GREEN. Relevant scheduler tests **57 passed**. Verified Jest **146/146 (2118 passed /4 skipped; 0 failed)** · `npx tsc --noEmit` clean · `npm run lint` **0 errors** (existing warnings only) · `npm run quickbuild` **198/198** · `git diff --check`. **Not checked:** production `outbound_notifications`,`cron_jobs`,`worker_tasks`, schedule drift, triggering; read-only approval expired undecided; no production change. Lesson 196. |
| **v3.64.10 (draft)** | 2026-12-11 | **Serverless pg pool cap for `53300` connection exhaustion**: `lib/db-guard.ts` adds pure `resolveDbPoolLimits(env, isServerless)`; `lib/prisma.ts` + `lib/db/server.ts` cap per-instance pg pools on Netlify (`max:2`,`min:0`, otherwise `max:5`,`min:1`; positive-int `PRISMA_DB_POOL_MAX` override) reusing `isNetlifyRuntime()`. Root cause: pooled `DATABASE_URL` + per-instance pools in two modules + per-instance `instrumentation.ts` boot fan-out on ~30 cold-start lambdas exceed pooled endpoint backend / `prisma_migration` role limits (`53300`, `InitPostgres`, SQLite sync + leader + contract failures); pooled URL is not unlimited. New `lib/__tests__/pool-limits.test.ts`. **DB-down leader re-probe backoff** (this incident): `acquireLeaderLockDetailed`, `LEADER_DB_DOWN_MAX_MS`, increasing capped retry delays, reset on recovery; boolean `acquireLeaderLock` preserved; test `lib/__tests__/leaderDbDownBackoff.test.ts`. Verified targeted pool **4/4** + leader backoff **3/3** · Jest **146/146 (2117 pass /4 skip)** · `tsc` clean · lint **0 errors** · quickbuild **198/198** · doc sizes **159.2/256 KB** · `git diff --check`. No env/schema/package/prod. Prisma Cloud check skipped (user decision): removed `.github/workflows/prisma-deploy.yml`; `prisma.config.ts` `service.build` left harmless; `Tradenext` production DB not deleted. Branch `fix/serverless-db-pool-cap`. **Committed `d05e1d3`,`d00345e`, + leader backoff; pushed; PR #184**; no merge/deploy. Lesson 195. |
| **v3.64.9 (draft)** | 2026-12-10 | **Prisma-8 `User` + production migration learnings + two verified repo fixes**: append `.agents/docs/prisma-8-prod-migration.md` §12–§14; verify Prisma-8 contract/config, `User`, CLI vs Netlify `DATABASE_URL`,`DIRECT_URL`, migration checks + scenario checklist; earlier production `GET /api/users?paginate=true&page=1&limit=1` **500 `ENOTFOUND base`**, latest **500 `Failed to connect`**; `GET /api/users` no query **400 `Invalid query parameters`**; unauthenticated `GET /api/admin/users` **401**. Fixed `app/api/users/route.ts` `searchParams.get(...) ?? undefined` (+ 8/8 route test; full Jest 143/143, tsc clean, lint no errors, quickbuild 198/198); added corrected `.github/workflows/prisma-deploy.yml` `build-command: npx prisma contract emit && npm run quickbuild` (no `npx prisma db migrate`) + v5 checkout/setup-node, after Prisma Cloud run `48421618278` failed at `npx prisma db migrate` `[DRIVER.CONNECTION_FAILED]`. No source/schema/package change; no production schema migration; no Prisma Cloud recheck, commit/push/PR; no secrets/PII; no auto git. Later approved production Netlify env change (`DATABASE_URL`,`DIRECT_URL` write-only, direct host for runtime) + redeploy `6b1ad01399e1f020ccd93889` restored DB connectivity: login succeeded, `/api/users` 200, admin pages 200, fresh logs 0 DB/SQLite/leader errors. Env values not printed; local source/workflow fixes still not deployed. Memory + session + handoff updated. Also fixed admin worker task order to strict `createdAt.desc()` with route regression test and queued `deploy_prep` as a durable worker task to eliminate Netlify HTTP 502 (21/21 dbHealthRoute). Lesson 194. |
| **v3.64.8 (draft)** | 2026-12-09 | **Prisma-8 daily-price flush + retry-safe cache** (branch `feature/issue-138-sheets-reconciliation`): `flushDailyPricesToDb` called removed Prisma-7 `(prisma as any).$executeRawUnsafe`, failing every `CHUNK=200` chunk before DB on Prisma 8; unconditional cache clears discarded failed/concurrently re-cached records. Added `dynamicRawExecute` (`lib/db-raw.ts`) on guarded `getPrisma8Pool` + `pool.query(sql, values)`, `$n`, separate bound params, `rowCount ?? 0`, error propagation. `priceCache` uses it; generated `INSERT INTO daily_prices ... ON CONFLICT (ticker,"tradeDate") DO UPDATE SET ...`, chunking, API return, `written += chunk.length`, `errors += chunk.length`, and `written` = chunks accepted by DB unchanged; per-chunk removal only after `dynamicRawExecute` resolves, only when `state.prices.get(rec.ticker) === rec`; failed chunks + concurrent replacements retained; no `state.prices.clear()`. Regression `lib/__tests__/db-raw.test.ts` + `lib/__tests__/priceCache.test.ts`. Callers unchanged (`priceSyncService`, scheduled `startDailyPriceFlushTimer`, admin `POST /api/admin/db-health` `flush_prices`). Verified targeted **15/15** · Jest **142/142 (2101 pass /4 skip)** · `npx tsc --noEmit` clean · `npm run lint` no errors (pre-existing warnings); quickbuild **198/198**. **Separate production blocker:** pasted 2026-12-09 logs `SqlConnectionError`, `SQLite totalRows=0`, `Leader lock claim failed`, `Intelligence cache restore failed`, startup logs; DB-wide outage can't be fixed by raw replacement; check pooler reachability, `max_connections`, pool saturation, plan limits, instance churn; `SqlConnectionError`/`totalRows=0`/`Daily price flush` don't prove `daily_prices` cause; no production checks/fix; Spec 40 + `lib/sqlite.ts` conditional snapshot upload (`:2501-2504`) not fixed. No schema/API/package/env/prod. Lesson 193. |
| **v3.64.7 (draft)** | 2026-12-09 | **Replace ESLint with Oxlint + bump TypeScript to 7.0.2** (same PR #181 branch): `typescript-eslint@8.75.0` peer `<6.1.0` blocked TS7; Oxlint's type-aware backend (`oxlint-tsgolint`) is built on TypeScript 7's Go implementation. `npx @oxlint/migrate --type-aware` converted `eslint.config.mjs` → `.oxlintrc.json` (react-hooks rules → native `react` plugin; 2 unsupported rules skipped); `react/purity` set to `warn` for 6 new Date-in-render diagnostics. Removed `eslint`, `eslint-config-next`, `@eslint/eslintrc`, all TS-eslint overrides; `lint` script is `oxlint --type-aware`. GitHub Actions call no lint command (only `tsc-baseline` — passes 0/0). Verified: tsc 7.0.2 clean · `npm run lint` 0 errors · `check-tsc-baseline` 0/0 · Jest **141/141 (2092 pass / 4 skip)** · quickbuild **198/198**. No schema/env/prod change. Lesson 192. |
| **v3.64.6 (draft)** | 2026-12-09 | **OpenCode TypeScript LSP fix**: `.opencode/opencode.json` LSP entry used invalid V2 key `enabled` and `npx typescript-language-server` without `-y` (not installed locally → download prompt in the background service). Fixed to `npx -y typescript-language-server --stdio`; `opencode reload` applied, `opencode debug config` confirms, JSON parses clean. TypeScript stayed at 5.9.3 at that point (TS7 blocker later addressed via the lint-stack change). No package/schema/env/prod change; no commit/push/deploy. Lesson 191. |
| **v3.64.5 (draft)** | 2026-12-09 | **Netlify secrets-scan build fix** (branch `fix/netlify-secrets-scan-claude-skills`; PR #179 merged, prod deploy blocked): Netlify scanned the value of the weak `ADMIN_OTP` 6-digit env var inside committed third-party Prisma docs under `.claude/skills/prisma-8/` (ordinary timestamp/duration examples). Build itself green (contract emit, 198 static pages, functions bundled); failure was **secrets-scan stage only** (`exit code 2`). Fix: added `.claude` to `netlify.toml` `SECRETS_SCAN_OMIT_PATHS` (canonical copies already live under omitted `.agents/skills`); guardrail added below. Second occurrence of the PR #112 `public/sql-wasm.wasm` collision — root cause is the low-entropy secret, not the docs. No code/schema/package/env/prod change; no commit/push/deploy. |
| **v3.64.4 (draft)** | 2026-12-08 | **Plug-and-play AI provider (Spec/Plan 48, approved)**: `AI_PROVIDER` preset (`openrouter` default, `gemini`, `groq`, `cerebras`, `mistral`, `together`, `huggingface`, `ollama`, `custom`) + `AI_BASE_URL` override + `AI_API_KEY` (falls back to `OPENROUTERKEY`/`OPENROUTER_API_KEY`); resolver in `lib/services/ai/config.ts` (`resolveAiProvider/BaseUrl/ApiKey/Endpoint`, never throws); `llm-provider.ts` + `connectionTestService.ts` use it and send OpenRouter-only fields (`session_id`, `reasoning`, `openrouter:*` tools, response-healing plugin, attribution headers) only for OpenRouter; `modelChain.ts` scopes fallbacks per provider (`AI_FALLBACK_MODELS` CSV for others); admin AI page shows provider, endpoint and masked key. Default unchanged (OpenRouter). Capability/spec/plan 48. Verified: tsc clean · Jest **141/141 (2092 pass / 4 skip)** · lint **0 errors / 89 warnings** · quickbuild **198/198**. No schema change; env values are user-set. |
| **v3.64.3 (draft)** | 2026-12-07 | **Durable serverless worker/cron + Swing auto-generation** (branch `feature/prisma-8-upgrade`; local build only, deploy user-controlled): restored the Spec 42 chain removed in v3.60.0 — `netlify/functions/worker-dispatch.mjs` (scheduled courier, `*/5 * * * *`) + `worker-runner-background.mts` (POST-only, constant-time `WORKER_DISPATCH_SECRET`, zod envelope, 13-min budget) + `lib/services/worker/netlify-runner.ts` (Prisma 8 port; lease, cron tick, one atomic claim, conservative per-type budget) + its 10-test suite; `WORKER_DISPATCH_SECRET` set in Netlify env (functions scope, secret, never printed). **Function size fixed** `worker-runner-background` **608 MB → 38 MB** via `[functions."worker-runner-background"] included_files` exclusions (`.next`, `logs`, `worker_logs`, `.env`, `*.map`) after NFT traced `lib/sqlite.ts` wasm/logs probes; all 4 functions < 250 MB. **Swing auto-generation** (user decision): `isSwingAutoDue` + `autoGenerateSwingAnalysis` on the daemon tick (weekday, ≥16:00 IST, once/day, 30-min backoff) + 5 tests. Production DB evidence: system tasks were reaped "pending past 60 min"; last successful performance check 2026-11-30; last swing job 2026-09-07; Google Sheets has no config row. `npx tsc --noEmit` clean · Jest **140/140 (2081 pass / 4 skip)** · lint **0 errors / 90 warnings** · Netlify build functions bundling OK on Windows except the known edge `[turbopack]_runtime.js` issue. No merge/deploy. |
| **v3.64.2 (draft)** | 2026-12-07 | **Full Prisma 8 cutover (branch `feature/prisma-8-upgrade`; local only, no production cutover):** single runtime in `lib/prisma.ts` — `prisma`/`db`/default = `db8`; `@prisma/client`, `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation` removed (11 packages uninstalled); every call site ported to `db8.orm.public.<Model>` (app/api routes, server components, lib services/alerts/auth/market-cache/rate-limit/index/stock/sqlite mirror/push sinks, scripts, `prisma/seed.ts`); `.cjs` helpers → `.ts`; `scripts/close-db.ts` ends the caller-owned pg pool; Prisma-7 Jest mock deleted; `prisma@7.10.1 studio` script removed (`npm run seed` added; Prisma 8 CLI has no studio); no `prisma generate`/`migrate deploy`/`db push`/`db seed`. **Verified locally (Docker PG16.16):** `npx prisma db verify` pass, `prisma migration status` up to date, seed completes, `npx tsc --noEmit` clean, Jest **139/139 (2066 pass, 4 skip)**, lint **0 errors / 89 warnings**, quickbuild **198/198**. Lessons 188–189. No prod DB, no deploy. |
| **v3.64.1 (draft)** | 2026-12-06 | Local Prisma-8 DB verification + runtime fixes (branch `feature/prisma-8-upgrade`; **not tested in prod**; no prod/schema-package-env change beyond local Docker): local Docker `timescaledb` `latest-pg14`→`latest-pg16` (RC needs PG15+ capabilities), volume wiped clean; `prisma.config.ts` `requiredCapabilities` `postgres16`+`postgresDriver`; contract re-emitted (storageHash `b2e1318e…`); stale old-RC baseline/snapshot regenerated via `prisma migration plan` → `migration status` **Up to date**; `prisma db verify` **pass** (85 tables, PG16.16); **runtime bug fixed** `dynamicRawQuery` (`lib/db-raw.ts`) now runs dynamic SQL on the guarded pg pool (`getPrisma8Pool()` in `lib/prisma.ts`) instead of `db8.runtime().connection().query(sql, params)` which only accepts encoded plans (would hang/throw); db-raw tests updated. Local DB seeded. Evidence: 29/29 runtime ops (ORM CRUD/createAll/upsert/aggregate/transaction/raw query+execute/dynamic raw + Prisma-7 lane) on local Docker; `npx tsc --noEmit` clean; Jest **138/138 (2046 pass, 4 skip)**; lint **0 errors / 89 warnings**; quickbuild **198/198**. Lesson 188. No commit/push/PR/deploy. |
| **v3.64.0 (draft)** | 2026-12-06 | **Prisma-8 + harness final docs sweep** (branch `feature/prisma-8-upgrade`; Spec 44 in progress; **NO tested claim**; no API/schema-pkg-env/prod change; no merge/deploy; no auto git): **Prisma-8** — native `prisma/contract.prisma` + `prisma.config.ts` `definePrismaConfig`/`ormConfig` + retained `prisma/schema.prisma`; `prisma` CLI `^8.0.0-rc.34`, `@prisma/orm-postgres` `^8.0.0-rc.24`; Prisma-7 `@prisma/client`/`@prisma/adapter-pg`/`@prisma/instrumentation` `^7.10.1` + `@prisma/extension-accelerate` `^3.0.1` retained; transitional dual runtime `prisma`/`db` + `prisma8`/`db8` in `lib/prisma.ts`; shared `lib/db-guard.ts`; raw `lib/db-raw.ts`; `lib/json-types.ts`; `db8.orm.public.<Model>`; `db8.transaction`/`db8.query`/`db8.execute`; P2002→23505; Decimal→string; `contract emit`→`prisma/generated`, `db sign`/`migration plan`/`db migrate`, `prisma migrations/app`+`snapshots`; `prisma db push`→`prisma db update`(non-prod)/`migration plan`+`db migrate`, `prisma validate`/`generate`/`migrate deploy` removed, `prisma studio`→`prisma@7.10.1 studio`; `lib/sqlite.ts` mirror untouched; partial call-site migration (`syncedDataService`, `intelligence/cache`, `chartinkScreenerService`, `dividendCalendarService`, `leader`, `alertService`, `historicalPriceSyncService`, `accelerateProbe`, …); not pure Prisma 8; not all tests green; not production-cutover. Build `prisma contract emit && prisma db migrate`; `postinstall` `prisma contract emit`. Docs `.agents/docs/prisma-8-upgrade.md`, `.agents/docs/prisma-8-call-site-migration.md`, `prisma-8` skill, `docs/designDoc/ph44-prisma-8-upgrade-design.md`. **Harness** — canonical `.agents/orchestration-loop.md`, `.agents/master-todo.md`, append-only `## Stream <id>`, `unified-memory` reconciliation, `.agents/rules/opencode-config-integrity.md`, `.opencode/opencode.json` serialized single-writer (no raw control chars; re-`JSON.parse`; `opencode debug config/mcp list/agents`; `opencode reload`; `question`; no nested; no `experimental.subagent_depth`; no `.opencode/skills`); `.agents/CHANGELOG.md`+`.agents/changelog/versions-v3.64.md`. No commit/push. |
| **v3.63.1** | 2026-12-05 | ECC contribution-review wiring (docs/skills only; no `.opencode/skills`, no nested, no `experimental.subagent_depth`, no package/schema/env/prod, no auto `gh`, not tested): wire `ecc-contribution-review` + `skill-host-compat` + `writing-skills` + `ecc-conventions` + `gh-helper` + `cloudflare-security-audit` + `verification-loop` on `gh-helper`. Changed `.agents/agents/gh-helper.md`, `.opencode/opencode.json`, `.agents/AGENT-SKILL-MATRIX.md`. No API/schema/env changes; no commit/push. |
| **v3.62.1** | 2026-12-01 | Worker/cron durability hardening (SRE; prod=Netlify serverless finding; no schema/pkg/prod): C1 **fail-closed leadership** worker/cron (`isLeader`/`watchLeaderRole` `failOpen`, **`failOpen:false`** worker+cron+engine+`ensureDailyRecommendationRan`, default kept; atomic `updateMany` claim still gate); C2 `TASK_TIMEOUT_MS` env **default unchanged 240min** (bounded `Promise.race`, can't abort in-flight, stale `running` reaping; **not** lowered), `STALE_MS` env; C3 `PENDING_STALE_MS` stale-`pending`→`failed` (1h,`0` off,not requeue,no ledger,live-worker); C4 `pollAndExecute` bounded; `GET/PUT /api/admin/workers/execute` **admin auth + atomic claim + `zod completed\|failed` + retry kept** (was no-auth+non-atomic+arbitrary; no machine-secret/ledger); `GET /api/admin/workers/status` **`take` cap**. **Spec42/fencing/chunking not done; S0 unproven.** tsc clean · Jest **129/129, 1985+4/0** · lint 0 errors/89 warnings · quickbuild **198/198** · OpenAPI · `tasks-cron-workers.md` fix+hardening. No schema/env/packages; no prod `POST/PATCH`; no migration; no push/deploy. |
| **v3.62.0** | 2026-11-30 | Daily Recommendations are BUY/SELL only (spec/plan 46): AI HOLD/invalid verdict → directional prediction target with `analysisMode="Prediction Targets"`; prompt asks BUY/SELL only; Today's Picks drops HOLD section + Hold summary card. TDD + headed Playwright (0 HOLD mentions). tsc clean · Jest **128/128 (1967+4)** · lint 0 errors · quickbuild **198/198**. Lesson 182. No schema/env/packages; no merge/deploy. |
| **v3.63.0** | 2026-11-30 | OpenRouter integration hardening (spec/plan 45, branch `fix/openrouter-integration-audit`): default model → `openrouter/free` (admin config/env picks concrete model); 6 dead `:free` IDs removed, builtins/catalog/fallback synced; screener prompt/route tool mismatch fixed; `session_id` + real OpenRouter usage (generation id, tokens, cache, cost, server tools) added to audit; opt-in `AI_REASONING_EFFORT`/`AI_SERVER_TOOLS`/`AI_JSON_MODE`/`AI_RESPONSE_HEALING`. OpenRouter MCP added globally (needs `/mcps` auth). tsc clean · Jest **131/131 (1978+4)** · lint 0 errors · quickbuild **198/198**. Lesson 180. No schema/env/packages; no merge/deploy. |
| **v3.62.0** | 2026-11-30 | Admin AI UX fixes after headed Playwright audit (`fix/admin-ai-monitoring-defects`): AI Monitoring called removed `/api/admin/decision/monitoring` → 404 → no stats/tabs and raw 404 HTML in the error banner; dead decision UI removed + error text sanitized + silent 30s refresh. Admin sidebar no longer double-highlights Dashboard; breadcrumb exact/longest-prefix fixed; nested `<main>` landmarks changed to `<div>`; stale model copy derived from config. TODO audit section + session folder. tsc clean · Jest **127/127 (1965+4)** · lint 0 errors · quickbuild **198/198** · headed 2 passed, 0 console errors, 0 HTTP 4xx. Lesson 179. No schema/env/packages; no merge/deploy. |
| **v3.61.5** | 2026-11-30 | Fix AI analysis "Request failed (500)" on `fix/ai-analysis-fallback-500`: RCA — `directPrompt()` never throws (returns `"AI request failed (HTTP nnn)..."` sentinel strings), and `getInvestmentIntelligence()` accepted a 429 string as an answer, broke the fallback chain, then its simplified retry hit the global default model (404 ZDR) → `failed` → 500. Now provider-error strings are filtered, configured primary included in `modelFallbackChain`, break only after successful parse, simplified retry on the answering model, quota vs transient distinguished; parser rejects `{"error":…}` envelopes. NEW 6-test regression suite + NEW `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md`. Targeted 42/42 · Jest **128/128 (1971+4)** · tsc clean · lint 0 errors · quickbuild **198/198**. Lesson 178. No schema/env/packages; no merge/deploy. |
| **v3.61.4** | 2026-11-30 | Lint cleanup on `fix/prisma-p1001-netlify-build`: register `@typescript-eslint`; `@typescript-eslint/no-explicit-any` off; `react-hooks/set-state-in-effect` + `react-hooks/immutability` **warn**; fix `react-hooks/static-components`, `preserve-manual-memoization`, `refs`, `set-state-in-render`, `purity`, `import/no-default-export`; `eslint --fix` + whitespace cleanup. `npm run lint` **0 errors / 89 warnings**, exit 0; `npx tsc --noEmit` clean; Jest **127/127 (1965+4)**; quickbuild **198/198**; Playwright **97 passed / 24 skipped / 1 flaky**, `ECONNRESET` noise; initial 120s webServer timeout retried green. No PII/secrets added. No schema/env change. |
| **v3.61.3** | 2026-11-29 | Fix Netlify P1001 build: `netlify.toml` no longer runs `prisma migrate deploy` in build; `npx prisma generate && preserve-mirror && quickbuild` only. Migrations applied separately with `npx prisma migrate deploy` using reachable `DATABASE_URL` + `DIRECT_URL` (direct `db.prisma.io`, not pooled `pooled.db.prisma.io`). Local `.env`: `prisma validate` + `migrate status` OK; `prisma generate` + `quickbuild` **198/198**; `npx tsc --noEmit` clean; Jest **127/127 (1965+4)**. No schema/env/DB change; no commit/deploy. Branch `fix/prisma-p1001-netlify-build`. |
| **v3.61.2** | 2026-11-29 | Fix `npm run lint` TS7 block on `feature/spec43-44-auth-otp-perf` (PR #169): pin `typescript` **5.9.3** (was `^7.0.2`) + `npm install` (lockfile reconciled). `typescript-eslint@8.74.0` peer `<6.1.0`; no typescript-eslint stable/prerelease supports TS7.0.2. `npx tsc --version` 5.9.3 · `npx tsc` clean · Jest **127/127 (1965+4)** · quickbuild **198/198**. **`npm run lint` no longer hard-blocked but NOT green** — 254 pre-existing (`eslint.config.mjs` doesn't register `@typescript-eslint`; `no-var-requires`→`no-require-imports`; `import/no-default-export`; react-hooks recommended; code); separate cleanup. TS version docs corrected to 5.9.3. Lesson 176. No app code/schema/env; no merge/deploy. |
| **v3.61.1** | 2026-11-29 | Session reconsideration + bookkeeping on `feature/spec43-44-auth-otp-perf` (PR #169): **Spec 43 re-verified DONE** (merged PR #156 `6343f53`; `analysisMode` schema/mirror/sinks/propagation; no "AI targets off"; corrected stale `TODO.md` "pending approval" + session-todos duplicates + `HANDOFF`/`latest.md` pre-merge notes). **Spec 44 re-validated still GATED** (Prisma 8 planning done; no runtime/code; actual Prisma `^7.10.1`; corrected `README` badge 7.9.1→7.10.1). **Session TODOs reconsidered/rewritten** (`.agents/session-todos.md`): accurate current + carried-forward; `TODO.md` Spec43→done + `waitUntil:'commit'` guard→done. **Verification this session:** `npx tsc --noEmit` clean · `npm run test` **127/127 (1965+4)** · Playwright **headed** `--project=chromium --project=chromium-logged-out --project=Mobile*` **36 passed/8 skipped/0 failed** · `npm run quickbuild` **198/198** · doc-size OK. **Finding:** `npm run lint` **BLOCKED pre-existing** — `typescript-eslint@8.74.0` doesn't support **TypeScript 7.0.2** (package `typescript ^7.0.2` + TS5.9.3 overrides not applied in node_modules; `npm ci` needs permission); corrected TS version claims (was 5.9.3) + Lesson 176. **No app code changed; no schema/packages/env; no merge/deploy.** |
| **v3.61.0** | 2026-11-29 | Branch `feature/spec43-44-auth-otp-perf` (uncommitted): OTP/password login no longer hangs to Netlify's 30 s wall — `lib/auth-db-timeout.ts` bounds post-auth DB writes in `lib/auth.ts` (`jwt()` session row + `signIn()` audit log) to 2.5 s. `instrumentation.ts` catches `startCronDaemon()` rejection (unhandled Prisma/Accelerate `fetch failed` crashed functions → "An unknown error has occurred" + timeout cascade). Spec 43 leftover: `evaluateSwingSignalStatus` normalizes `LONG→BUY`/`SHORT→SELL`/`OBSERVE→HOLD`. AI 429: `isQuotaExhausted()` no longer treats a provider-specific 429 as account-wide, so the model fallback chain runs (57/57 tests). Pooled-TCP switch code ready in `lib/prisma.ts` (`DATABASE_URL` authoritative). Targeted Jest green, tsc clean. Prod env verified via Netlify MCP + Prisma Remote DB ready; deploy required. Spec 44 Phase 0 only (A/B decision pending). |
| **v3.60.0** | 2026-11-29 | Netlify 250MB deploy fix: removed Spec 42 standalone Scheduled/Background worker functions (`worker-dispatch.mjs`, `worker-runner-background.mts`, `netlify-runner.ts`, its test) + `WORKER_DISPATCH_SECRET`; worker/task/cron now run **in-process on the Node.js side** (`instrumentation.ts` watchdogs on all runtimes). `external_node_modules` + `scripts/predeploy/prune-standalone.mjs` removed — its `[turbopack]_runtime.js` patch broke Linux SSR (`/var/task/.next/server/server/chunks/ssr/...` → 500) though upload succeeded. `@netlify/plugin-nextjs` pinned `5.15.8` via file-based `[[plugins]] pinned_version` + `$schema` in `netlify.toml`. Prod `main@35783f6` ready (2 fns 42.6/45.8MB) but 500 until patch removal; added `netlify-deploy-debug` skill + Lesson 174. |
| **v3.59.1** | 2026-11-28 | Netlify 250MB function-size fix on branch `fix/netlify-250mb`: `outputFileTracingExcludes` + `serverExternalPackages` + `scripts/predeploy/prune-standalone.mjs` + `install-command="npm ci"`/`NPM_FLAGS` + `.github/workflows/netlify-function-size.yml` PR gate + `scripts/dev-checks/check-function-size.mjs` + `clsx`. **No `onnxruntime-node`/`@huggingface/tokenizers`/Laya/decision-engine.** |
| **v3.59.1** | 2026-11-27 | Netlify Function Size PR gate: `.github/workflows/netlify-function-size.yml` (on PR, `npx netlify build` on fresh `npm ci` + `node scripts/dev-checks/check-function-size.mjs` — every `.netlify/functions/*.zip` < 250MB) + `scripts/predeploy/prune-standalone.mjs` now **re-applies the local @netlify/plugin-nextjs patches** at build time (node_modules isn't committed — fresh `npm ci` on Netlify/GitHub would lose them), plus the `[turbopack]_runtime.js` `RUNTIME_ROOT` Windows patch. Edge `___netlify-edge-handler-node-middleware` Windows local build remains a separate known issue. |
| **v3.58.0** | 2026-11-15 | Spec 43 prediction targets & `analysisMode` (`feature/spec-43-prediction-targets`, commit prepared): per-stock AI/Prediction targets across Swing+Daily (DB/mirror/sinks/APIs/UI/Telegram/exports/Sheets), no "AI targets off", daily fallback never HOLD, swing auto prediction, bounded perf backfill. Targeted Jest 174/174, lint 0 err, quickbuild 202/202. Detail `.agents/changelog/versions-v3.58.md`. |
| **v3.57.0** | 2026-11-15 | PR #155: canonical `.agents/skills` (format A), WebMCP, rules/cmd/orchestration+handoff updates, perf lastCheckedAt + index/NIFTY TOTAL MARKET fixes. Jest 36/36, lint 0. `.agents/changelog/versions-v3.57.md`. |
| **v3.53.0** | 2026-11-02 | Spec 36 AI-down actionable picks + dedupe daily notice (COMMIT PENDING USER; D9). Quota predicates+latch, BUY/SELL fallback. `.agents/changelog/versions-v3.53.md` (Lesson 167). |
| **v3.56.0 (draft)** | 2026-11-08 | Spec 42 durable Netlify worker/cron (post PR #154): spec/plan + fail-closed leader/tests; runner/checkpoint pending schema approval. `.agents/specs/42-durable-netlify-worker-cron.md`. |
| **v3.52.0** | 2026-10-22 | Spec 34 — 4 user-reported prod defects (COMMIT PENDING USER, D9; detail `.agents/changelog/versions-v3.52.md`, Lesson 165). (1) **Batching + ranking**: `BATCH_SIZE 5→20`, `CONCURRENCY 5→3` (100 stocks = 5 calls) + new exported `rankStockAnalysisResults()` applied **once after the batches combine** — success → confidence → screener score → marketCap → symbol — re-asserted on `successfulResults` in `dailyRecommendationService` (its `rankActionableByConfidence` was dead code). (2) **Swing Telegram = durability**: the send lived only at the tail of `processSwingAnalysisJob` (Netlify freezes the request path) and the recovery path marked `failed` **silently** → durable `payload.tgNotifiedAt` (JSON, no migration) + `notifySwingTerminal(jobId)` (`SWING_TG_WINDOW_MS` 6h, at-most-once, payload merged) called from the processor tail, the recovery path, both terminal serves and a 1h sweep of the newest jobs (new `getSwingAnalysisJobs({order:"desc"})`); `failed` now sends the honest `buildSwingUnavailableNotice()`. Job-awareness also moved **before** the `staticCache` short-circuit (the analyze=0 poll was serving a cached `skipped` feed, flipping the banner back to "AI targets off" ~15 s after Refresh — found in live verification, not by unit tests). (3) **Single Telegram header**: `broadcastToSubscribers(..., {prependTitle:false})` — builders own the `🔔` line. (4) **Logger mirror**: one change in `lib/logger.ts` — extra native `console.log/warn/error("[LEVEL]", msg, ...args)` beside the formatted line (`LOG_CONSOLE_EXTRA=false` off, silent in tests). Deleted the no-op `onSuccess` in `SwingTab.tsx`. Gates: tsc **46 exact (prod 0)** · Jest **138/138** · eslint 0. |
| **v3.51.0** | 2026-10-16 | Spec 32 prod resilience — 3 independent fixes (user direction; D9). (1) **AI daily free-quota latch**: new `lib/services/ai/quotaLatch.ts` (zero Prisma; `_backup_meta` KV + globalThis) — the first `free-models-per-day` 429 latches the UTC day, `analyzeStocks` then short-circuits (zero HTTP), self-clears at rollover/`resetAt`; surfaced via `GET /api/admin/ai/monitoring` (`quota`, `?type=quota`) + `POST {action:"clear-quota"}` + an amber AI-Monitoring banner. (2) **Breaker now keys on the cause**: `isPlanLimitHoldError` narrowed to `P6003`/"hold on your account"/`planLimitReached` — a transient `PrismaQueryTimeoutError` no longer opens the 5-min freeze (per-query degradation kept). (3) **Degraded-queue dedup**: `DEGRADED_DEDUP_SQL` status-agnostic + window = the job's OWN cadence (`cronNextGapMs`→`cronDedupWindowMs`, clamp 60s…32d, 90-min fallback) — a completed run no longer re-fires every 5-min resync while the mirror `next_run` stays static. Also 2 stale v3.50.0 `dbHealthRoute` tests → async 202. Gates: tsc **46 exact (prod 0)** · Jest **138/138 · 2078 pass / 4 skip / 0 fail** · eslint 0 · quickbuild 201/201 · admin AI-monitoring verified (Playwright, 0 console errors). Lesson 163. Full detail: `.agents/changelog/versions-v3.51.md`. |
| **v3.50.0** | 2026-10-15 | Prod hotfixes (COMMIT PENDING USER, D9). (1) **Deploy-prep 502 → async**: `POST /api/admin/db-health` `deploy_prep` now enqueues a `deploy_prep` worker task (202 `{queued,taskId}`, audit `ADMIN_DB_DEPLOY_PREP_QUEUED`; executor `executeDeployPrep`) instead of running flush+backup+mirror-sync in-request under the Netlify gateway timeout. (2) **AI-unavailable Telegram spam**: Spec 30 `ensureDailyRecommendationRan` re-enqueued a run every 5-min resync while every stock failed (`hasSuccessfulRunToday` false on all-fail days) → ~70 runs/notices in prod (2026-10-14/15); Fix A = per-UTC-day dedup (≤1 catch-up/day), Fix B = catch-up retries silent (`notifyAiUnavailable=false` when `payload.source==="catchup"`). Root trigger external: OpenRouter free-tier 429 daily-quota. tsc 46 exact (prod 0) · targeted Jest green · Lesson 162. Full detail: `.agents/changelog/versions-v3.50.md`. |
| **v3.49.0** | 2026-10-11 | Specs 28–31 completion + PR #135 CI fixes (code `28d6806`, D9) — authored the missing Spec 30/31 plan tests + fixed both red checks: Quality Gate (page.tsx `SheetsStatus.missingEnvVars` — baseline NEVER raised, raw tsc 46 prod 0) and Playwright route-mock drift (Lesson 161). Gates: tsc **46 exact (prod 0)** · Jest **137/137 · 2053 pass** · e2e **126 passed / 0 failed**. Full detail: `.agents/changelog/versions-v3.49.md`. |
| **v3.48.0** | 2026-10-10 | Spec 27 Async Google Sheets re-scan (branch `fix/daily-rec-swing-cron-worker`, base `main` PR #134 MERGED, Spec 26 COMMITTED `44156e6`) — migrated rescan to worker task queue (type `google_sheets_rescan`, #30, `degradedSafe:false`, `maxRetries:0`) to prevent Netlify 502 from synchronous scans. `POST /api/admin/google-sheets/rescan` → 202 queued (never scans in-request), executor runs screener/custom, console polls `GET /api/admin/workers?taskId=` (3s×200). Live-verified: task `bbd49e8c-0da9-480b-a148-c1aecc1388f9` 11:34→11:40:52 `{appended:1410,total:1410,delegatedExport:true}` (scan 13s). Gates: tsc **46 exact (prod 0)** · Jest **134/134** · eslint 0 on changed files. Lesson 160 (dev server kill delays worker start by leader lease TTL ~15min; task logs file-based `worker_logs/<taskId>.log`). Full detail: `.agents/changelog/versions-v3.48.md`. |
| **v3.47.0** | 2026-10-09 | Specs 25/26 (branch `fix/daily-rec-swing-cron-worker` on `main`; Spec 25 COMMITTED `480cd3b` +14/−274, pre-commit green; Spec 26 code committed separately — MERGE/DEPLOY user-only, D9). (25) **Scheduled-execution reliability**: `catchUpMissedCronJobs()` (`CRON_CATCHUP_WINDOW_MS=15min`) re-fires missed ≤15min at daemon boot + 5-min resync — Netlify ~2h suspension kills node-cron ticks; stale re-armed advance never fired; daemon defaults UTC (`DEFAULT_TIMEZONE="UTC"`), per-job override kept; live-smoke-verified. Lesson 159. (26) **GS header-label fix**: page.tsx declared a disjoint 6-state union while the server emits `"matched"|"drifted"|"absent"|"unknown"` (tabs.ts) — every healthy tab rendered "unknown" (confirmed prod). Fixed via `import type { HeaderState }` + exported 4-key `HEADER_BADGE` (`absent` = "no header yet" blue); server contract untouched. Gates: tsc **46 exact (prod 0)** · eslint 0 · new badge test **5/5** · admin page renders all tabs, zero console errors (dev reads `unknown` — no live sheet locally; mapping covered by unit test). Full detail: `.agents/changelog/versions-v3.47.md`. |
| **v3.46.0** | 2026-10-09 | Specs 22/23/24 — ops-counter authority sync + Google-Sheets table-missing tolerance + cron missed-tick catch-up (user-approved specs/plans 22/23/24; branch `feature/fix-ops-counter-authority-sync` = PR #134, HEAD `5a0ddb2`; COMMIT/PUSH PENDING USER) — (22) `buildQueryConsumption(state, live, planLimit, authorityToday?)` in `lib/services/opsMonthly.ts` — ops month mirrors the live day (`DbHealthCheck.live_ops_month`/`last_reset`); db-health route GET (counters + authority) + PATCH `set_ops_counter` (zod, :226/:444, audit `DB_HEALTH_SET_OPS_COUNTER`). (23) SQLite mirror-writer tolerates `P2021`/"does not exist" for the Google-Sheets tables (`logger.info` + `return null`, never throws); `netlify.toml` build = `prisma migrate deploy && preserve-mirror && generate && quickbuild` (**production-affecting — flag in PR**). (24) `catchUpMissedCronJobs()` with `CRON_CATCHUP_WINDOW_MS=15min`: missed ≤15min spawned (same guards as `checkScheduledJobs`, skip `running`), stale re-armed advance never fired; wired at daemon boot + 5-min resync tick. 10 new tests (7 catch-up + 3 wiring); Jest **133/134 suites · 1979 pass / 4 skip / 3 fail** (only pre-existing AGENTS.md doc-gate, Lesson 142) · tsc **46 exact (prod 0)** · ESLint 0 (8 files) · quickbuild **199/199**. Lesson 158. Full detail: `.agents/changelog/versions-v3.46.md`. |
| **v3.45.0** | 2026-10-06 | Spec 21 Degraded SQLite execution engine + preemptive plan-limit switch (user-approved; branch `feature/google-sheets-tracking`; COMMITTED `138d69a` + security-deps `a433039` + PUSHED + PR #133 all-9-checks GREEN + MERGED into `main` per explicit user approval — the 2026-10-02 P6003 hold-lift premise proved FALSE, breaker never opened in prod) — worker/cron core (recommendations + corp-actions) becomes degraded-mode + SQLite-first: precedence `off > forced > breaker > threshold` (hysteresis enter ≥180,000 / stay >160,000 / exit ≤160,000 AND breaker closed; `_degraded_state` persists operator mode only; **zero Prisma ops in the degraded branch incl. transitively**, Lesson 156); SQLite queue (90-min dedup, 5-task drain bound, 30-min stale-`running` reclaim); Netlify-Blobs ETag-CAS degraded leader (fail-closed); 29-type registry with 2 degraded-safe; admin `GET/POST /api/admin/degraded-mode` + 5 audit tags. 6 new suites (~144 tests) incl. Lesson 157 2×2 gate matrix; Jest **134/134 · 1972 pass / 4 skip / 0 fail** · tsc 46 exact · lint 0 · quickbuild 199/199 · doc budget 91.4/100 KB. Lessons 152–157. Full detail: `.agents/changelog/versions-v3.45.md`. |
| **v3.44.0** | 2026-09-28 | Spec 02 public `/privacy` + `/terms` (no auth, no effective-date line per user decision): truthful data disclosures, "tool, not adviser" + NSE disclaimers + 18+ + laws of India; Header links + sitemap + llms.txt. Unit 6/6 + e2e 4/4; tsc 46 exact · lint 0. Lesson 150. Detail: `.agents/changelog/versions-v3.44.md`. |
| v3.40.4–v3.43.0 | 2026-09-21–26 | Decision Engine CORE & monitoring · Laya real inference · Recommendations fallbacks · Google Sheets tracking (Spec 19/20) — COMMITTED/MERGED; detail in `versions-index.md` → `.agents/changelog/versions-v3.43.md` / `versions-v3.41.md`. |

> The full compact version history (v1.0.0 → latest) moved to **`.agents/changelog/versions-index.md`**
> and is no longer auto-injected into every session (context optimisation). Read it on demand.
>
> - Latest detail: `.agents/changelog/versions-v3.58.md` · `.agents/changelog/versions-v3.57.md`
> - Full changelog index: `.agents/CHANGELOG.md`
> - Topic → file manifest: `.agents/INDEX.md`

---

## Credentials & Testing

| Role | Email | Password |
|------|-------|----------|
| Demo | demo@tradenext6.app | demo123 |
| Admin | admin@tradenext6.app | admin123 |

- **Live site**: https://tradenext6.netlify.app/ · **Bot**: @tradenext6Bot

## Commands

```bash
npm run dev              # Dev server (port 3000)
npm run local            # Full local dev (cross-platform)
npm run build            # Migrations + Next.js build
npm run quickbuild       # Next.js build only
npm run test             # Jest — RUN ALONE, never chained with ';' (Windows quirk)
npm run test:watch       # Watch mode
npm run test:e2e         # Playwright e2e — full suite (all browsers/projects) against dev server on :3000
npm run test:e2e:ui      # Playwright UI mode (watch/filter/step) — `npx playwright test --ui`
npx playwright test --headed   # Run tests in a visible browser window (watch Playwright drive the site)
npx playwright show-report   # Open last Playwright HTML report
npx playwright show-trace test-results/<dir>/trace.zip   # View a trace
npm run lint             # Oxlint (type-aware)
npx tsc --noEmit         # Typecheck production files
npx prisma contract emit      # Regenerate Prisma-8 contract + ORM artifacts after schema/contract change (NOT `prisma generate`; Prisma-8 CLI; no tested claim in this sweep)
npx prisma db migrate          # Apply Prisma-8 migration workflow (`prisma migration plan` then `prisma db migrate`; NOT `prisma migrate dev`/`migrate deploy`; no prod/reset/drop; not tested)
npx prisma db verify           # Verify contract marker + schema match (local/dev; not tested)
npx tsx scripts/chartink-capture/capture.ts   # Capture Chartink clauses+tables → JSON configs + DB (run where browser works; --category/--id/--dry-run/--no-db)
npx tsx scripts/chartink-capture/capture.ts --category fundamental   # One category only
npx prisma db update           # Schema sync for NON-PROD/disposable DB only (Prisma-8; replaces `db push`; production uses `migration plan`+`db migrate`; not tested)
npm run seed             # Seed the DB via prisma/seed.ts on the Prisma 8 runtime (no `prisma db seed` in Prisma 8)
git config core.hooksPath .githooks    # Enable versioned hooks (fresh clone)
```

## Key Libraries

| Category | Library |
|----------|---------|
| Framework | Next.js 16 (App Router, nodejs runtime for Prisma/auth) |
| Language | TypeScript 7.0.2 (strict; `npx tsc` clean; CI `check-tsc-baseline` 0/0). Lint is **Oxlint** (`oxlint --type-aware` via `oxlint-tsgolint`, TS7-native type-aware backend): `npm run lint` 0 errors / warnings only; `.oxlintrc.json` replaced `eslint.config.mjs`; `react/purity` warn (6 Date-in-render sites). See Lessons 176/177/192. |
| Styling | Tailwind CSS 4.x |
| Database | PostgreSQL/TimescaleDB; **Prisma 8** `@prisma/orm-postgres@^8.0.0-rc.24` + CLI `prisma@^8.0.0-rc.34` (Prisma 7 packages removed); `prisma`/`db` = `db8`; `lib/db-guard.ts`; `lib/db-raw.ts`; contract `prisma/contract.prisma`→`prisma/generated`; local Docker PG16 verified, production cutover pending. Separate SQLite mirror `lib/sqlite.ts` (sql.js). |
| Testing | Jest 30 + Testing Library + Playwright |
| HTTP | node-fetch, SWR |
| Validation | Zod 4.x |
| Logging | pino (via `@/lib/logger`) |

---

## Agent Documentation Files

| File | Purpose |
|------|---------|
| `.agents/RULES.md` | Master agentic operating rules — read on first session / fresh clone |
| `.agents/SOUL.md` | Agent identity & principles — how agents think, behave, communicate |
| `.agents/CHANGELOG.md` | Version-history index → detail subfiles in `.agents/changelog/` (versions-v3/v2/v1, screener, corp-actions, serverless-logging, security-workers) |
| `.agents/rules/spec-driven-development.md` | ⚠️ MANDATORY for all feature development. Spec → Plan → Implement → Verify flow. Templates: `.agents/templates/spec-template.md` + `.agents/templates/plan-template.md`. Specs saved to `.agents/specs/`, plans to `.agents/plans/` |
| `.agents/rules/session-memory-rules.md` | Session/memory/handoff maintenance + git guidelines + token efficiency |
| `.agents/rules/session-decisions-flow.md` | ⚠️ MANDATORY per-session memory: `decisions.md` (decisions + reasoning) + `flow.md` (execution path/code touched) in `.agents/sessions/<YYYY-MM-DD-<hash>>/` — write during work, before code and at every code/package change |
| `.agents/rules/checklist.md` | Engineering guardrail checklist (v1.3) — hard contract for all changes |
| `.agents/rules/README.md` | Coding standards index (TS rules, imports, naming, errors, security) |
| `@Primer.md` | Session tracking - read at start of every session |
| `@agent-memory.md` | Activity log - tracks all agent work |
| `@Lessons.md` | Rules & corrections - read before every commit |
| `@HANDOFF.md` | Root orchestration state - read at start of every session |
| `.agents/session-todos.md` | Current session todo list - maintained during session |
| `.agents/sessions/` | Archived sessions as `YYYY-MM-DD-<hash>/` folders, each with `decisions.md` + `flow.md` (see `.agents/rules/session-decisions-flow.md`) |
| `.agents/pre-commit-workflow.md` | Pre-commit checklist - run before every commit |
| `.agents/security-checklist.md` | Security checklist - run before every commit |
| `.agents/linear-history.md` | Git flow & branching strategy (warn-only main) |
| `.agents/code-hygiene.md` | Code quality rules (ponytail minimal-code style) |
| `.agents/documentation-standards.md` | Documentation standards |
| `.agents/docs/` | Subsystem deep-dives (recommendations, tasks/cron/workers, monitoring, alerts, playwright-e2e) + DB-migration ledger (what/why/decisions for every migration) — read before editing those subsystems |
| `.agents/AGENT-SKILL-MATRIX.md` | Agent ↔ Skill ↔ Command mapping matrix |
| `.agents/handoffs/active/latest.md` | Current session handoff state |
| `.agents/handoffs/flow/` | Handoff flows: session-cycle, agent-to-agent, agent-to-human, error-recovery |

**Read order at session start:** `@HANDOFF.md` → `.agents/handoffs/active/latest.md` → `@Primer.md` → `@Lessons.md` → `.agents/session-todos.md`. (See `.agents/rules/session-memory-rules.md`.)

## Agent Operating Model (gardenify pattern)

- **Spec-driven development**: ALL feature work starts with a spec (`.agents/templates/spec-template.md`) → plan (`.agents/templates/plan-template.md`) → implement → verify. Specs and plans live in `.agents/specs/` and `.agents/plans/`. Workflow: `.agents/rules/spec-driven-development.md`. **No exceptions for features.** Trivial fixes (typo, import) may skip spec but MUST document in commit message.
- **Memory layout**: `@HANDOFF.md` (orchestration) → `latest.md` (live resume) → `@Primer.md` (status) → `@Lessons.md` (corrections) → `@agent-memory.md` (activity log).
- **Handoff = files, not prose**: update `.agents/session-todos.md`, archive to `.agents/sessions/YYYY-MM-DD-<hash>.md`, update `@HANDOFF.md` + `@Primer.md`. Next agent resumes from files, never conversation memory.
- **Self-healing**: verify before claiming — `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild` (production build — Netlify deploys the same command, so a broken build blocks deploys) after any change. Trust the repo over memory (re-read files).
- **Anti-hallucination**: every claim traces to a commit, tracked doc, passing test, or verified live check. Never invent file paths/API shapes — grep/read first.
- **Token efficiency**: small targeted reads; index files (@AGENTS.md, `@Lessons.md`) over full dumps; read slices by offset/limit; keep session-todos short (archives absorb history).

## Git Hooks (versioned in `.githooks/`)

```bash
git config core.hooksPath .githooks
```
- `.githooks/pre-commit` — WARN on main/master; BLOCK hardcoded secrets + staged `.env`; WARN console.log, junk artifacts, tsc errors.
- `.githooks/post-commit` — checkpoint log to `.agents/handoffs/checkpoint.log` (gitignored).
- `.githooks/pre-push` — WARN on main/master.
- Never bypass with `git commit --no-verify` unless intentional.

## Plugins & MCP (how agents extend TradeNext)

`.opencode/opencode.json`: plugins `opencode-helicone-session`, `opencode-wakatime`; MCP: Context7 (library docs), Playwright (UI testing — agentic browser automation for exploratory checks; scripted regression guards live in the `playwright-e2e` skill/`e2e/` suite), gh_grep (code search), sequential-thinking, memory (knowledge graph), chrome-devtools (performance/Lighthouse/network), filesystem, **Netlify** (`@netlify/mcp` — server logs/deploys/site queries; server-log-analysis skill for triage). **LSP:** TypeScript diagnostics via `npx -y typescript-language-server --stdio`; V2 server keys are only `command`/`extensions`/`disabled`/`env`/`initialization` (no `enabled` key — Lesson 191).

## Skills, Agents & Commands (extensible system)

TradeNext uses a layered skills/agents/commands system. Mapping matrix: `.agents/AGENT-SKILL-MATRIX.md`.

| Layer | Location | Notes |
|-------|----------|-------|
| Skills (canonical) | `.agents/skills/<name>/SKILL.md` | Format A: folder per skill + `SKILL.md` (YAML frontmatter), optional `references/`; **source of truth for all LLMs** |
| Agent profiles | `.agents/agents/<name>.md` | Expertise, workflow, skills/tools, handoff triggers |
| Commands | `.agents/commands/<name>.md` | `/command` templates and required output shapes |
| Wiring | `.opencode/opencode.json` | `agent:` + `command:` + MCP/tool bindings |
| Rules & memory | `.agents/rules/`, `.agents/handoffs/`, `.agents/sessions/` | Checklists, session/handoff/continuation, orchestration health |

**Focused skills**:

| Skill | Agent | Command | Purpose |
|-------|-------|---------|---------|
| `spec-driven-development` | orchestrator / planner / code-writer / tdd | — | mandatory feature workflow: approved capability → spec → plan; `OPEN QUESTIONS` + human approval gates |
| `docs-updater` | doc-writer | `/docs-update` | repo doc updates after every implementation |
| `wiki-creator` | wiki-publisher | `/wiki-publish` | publish GitHub wiki pages (GitHub-renderer-safe mermaid) |
| `bug-finder` | bug-hunter | `/find-bugs` | hunt/reproduce/verify bugs, layer contract audits |
| `ux-enhancer` | ux-designer | `/ux-audit` | UI/UX audit (states/responsive/dark-mode) + enhancement |
| `nse-integration` | — | — | NSE API integration patterns (nseFetch, caching, cookie handling) |
| `playwright-e2e` | e2e-agent | — | committed e2e suite (`e2e/`, `npm run test:e2e`): regression guards, cross-browser + mobile |
| `playwright-debug` | qa / e2e-agent / bug-hunter / ux-designer / code-reviewer / tdd | — | Playwright developer debug toolkit (Inspector `--debug`, UI Mode, Codegen, Trace Viewer, HTML report) — diagnose failing/flaky tests + generate stable role/text locators |
| `playwright-cli` | — | — | exploratory browser testing via Playwright MCP tools (not committed) |
| `server-log-analysis` | observability | `/server-log` | server log triage/clean/format (Netlify raw logs, DB layers, cleaning protocol, incident playbook) |
| `netlify-deploy-debug` | deploy-agent | — | Netlify deploy-log triage: stage map, branch/context/commit checks, safe preview triggers, plugin/env/250MB failures |
| `webmcp` | webmcp-integrator | — | implement WebMCP (`document.modelContext`) tool surfaces in web pages (client-only, secure, schema-driven) |
| — | orchestrator | `/orchestrate` | decompose ≥2 independent workstreams → parallel dispatch (Tier A) or chunked-sequential (Tier B); monitors health, persists handoff/continuation state |
| `gh` | — | — | GitHub CLI workflow (PR create/review conventions + learnings — see matrix) |
| `ecc-contribution-review` | gh-helper | — | prepare an ECC skill contribution for maintainer review (observations + evidence; `require_review`, not approval; canonical `.agents/skills`, no `.opencode/skills`) |
| `skill-host-compat` | gh-helper | — | host-compat gate for Codex/Cursor skill copies (Claude-only substitutions, frontmatter keys, `.agents/skills`); run before skill PR |
| `writing-skills` | gh-helper | — | skill authoring TDD (RED/GREEN/REFACTOR; `Use when…` description; no nested `subagent`) |
| `ecc-conventions` | gh-helper + others | — | TradeNext conventions, validation/security/error handling, no auto git/sensitive ops, no `experimental.subagent_depth` |
| `cloudflare-security-audit` | gh-helper + coding-security | — | pre-commit/pre-PR static security audit (XSS, serverless, secrets, AI calls); block HIGH/MEDIUM unfixed |
| `verification-loop` | gh-helper | — | verification report (build/types/lint/tests/security/diff; target acceptance; no claim without run + observed) |
| `shell` | — | — | Windows cmd.exe shell workflow — quoting/pipe traps, no `grep`/`head`/`tail`, use the `grep`/`read` tools on output files |
| `design-diagram` | — | — | architecture/flow/sequence/data-flow/class diagrams as standalone HTML |
| `graphify` | — | — | codebase knowledge graph (`graphify-out/`) — see matrix |
| `hallmark` | — | — | high-design, pro-typography HTML pages — see `nutlope/hallmark` |
| `matt-pocs` | — | — | time-boxed POC spikes with smoke/timing + `VERDICT.md` |
| `ponytail` | — | — | minimal-code style — smallest implementation |
| `superpowers` | — | — | productive rhythm (rhythm source: `obra/superpowers`) |

**Adding a new skill**: create `.agents/skills/<name>/SKILL.md` (+ optional `references/`) → add/update agent profile + command → wire `opencode.json` if needed → update `.agents/AGENT-SKILL-MATRIX.md` and this table. Do **not** add skills under `.opencode/skills` (avoid confusion; `.agents/skills` is canonical).

**GitHub wiki gotchas** (wiki-creator skill): wiki git repo is lazy-created (create first page via web UI before cloning); GitHub's mermaid renderer is stricter — quote ALL labels with specials (`A["text<br/>more"]`, `E3["action: none|buy|sell|paper_trade"]`).

---

## ⚠️ MANDATORY: Code Hygiene & Artifact Cleanup

**Before every commit:** run `git status` and review ALL untracked/modified files. Delete junk: Playwright snapshots (`*.yaml` in root), screenshots, `dev-server.log`/`next-dev.log`. Verify `.gitignore` covers new artifact patterns. Check no secrets/tokens in diff, no dead code or `console.log`. Review diff size.

| Junk file | Source | Action |
|-----------|--------|--------|
| `*.yaml` (root) | `npx playwright-cli snapshot` w/o `--filename` | Delete or use `--filename=.playwright-cli/snapshots/` |
| `dev-server.log`, `next-dev.log` | dev server redirect | Delete |
| `screenshot-*.png` | Playwright MCP | Delete or move to `e2e-screenshots/` |
| `worker_logs/` | worker engine logging | Already gitignored |

## ⚠️ MANDATORY: Documentation Update Rule

**Documentation MUST be updated IMMEDIATELY after any implementation. If docs are not updated, the task is NOT complete.**

1. **AGENTS.md** — add compact row to version table + bullets to `.agents/CHANGELOG.md` (files changed, root cause/feature)
2. **@Primer.md** — Current Project Status + Session History
3. **@agent-memory.md** — activity log entry
4. **@Lessons.md** — new lesson if pattern/bug discovered

## Usage

1. **Start of session**: Read `@HANDOFF.md` → `latest.md` → `@Primer.md` → `@Lessons.md` → session-todos
2. **During work**: Log in `@agent-memory.md`, update `latest.md` handoff, maintain session-todos
3. **Before commit**: Read `@Lessons.md`, run pre-commit workflow + hygiene checklist
4. **End of session**: Update `@Primer.md`, archive handoff

---

## Common Patterns

### Caching
```typescript
const cacheConfig = nseCache.stockQuote(symbol);
const data = await enhancedCache.getWithCache(cacheConfig, fetchFn, pollingConfig);
```
- **Market cache** (`lib/market-cache.ts`): NodeCache in-memory front (`mc:` keys, TTL 300/3600s) → DB `market_cache` → NSE. `getOrFetchNseData()` returns `source: "cache"` on memory hit.
- **Backtest data** (`lib/services/backtestDataService.ts`): memory `historicalCache` (24h) → temp table `backtest_history` (fresh ≤24h) → `daily_prices` (read-only) → NSE live + upsert temp. Returns `dataSource: "memory"|"db"|"nse"`. **NSE-fetched bars are NEVER written to main `daily_prices`** (temp table only, pruned at 30d).

### API Fetching
```typescript
const data = await nseFetch("/api/endpoint", "?param=value");   // cookies + caching handled
```

### Background Sync (fire-and-forget, never blocks the response)
```typescript
syncService.syncFinancials(symbol, data).catch(err =>
  logger.error({ msg: "Financial sync failed", symbol, error: err })
);
```

---

## Agent Lessons Learned

### Next.js 16 Runtime
- API routes using Prisma/Node.js/crypto MUST `export const runtime = 'nodejs'`. Auth routes MUST use Node.js. Edge runtime lacks `crypto`.
- Stale build errors → delete `.next` + restart dev server.

### Netlify Secrets Scanning (build-blocking, recurring)
- Netlify compares **env var VALUES literally** against repo files + build output. A low-entropy secret (e.g. a short numeric `ADMIN_OTP`) collides with ordinary docs, so the build dies at the **secrets-scan stage** (`exit code 2`) even when contract emit / TS / 198 static pages / function bundling all pass. Identify the failing stage first (`netlify-deploy-debug` skill).
- **Do not "fix" it by redacting example lines** — the same short value appears elsewhere (happened twice: `public/sql-wasm.wasm` PR #112, `.claude/skills/prisma-8/` v3.64.5). Real fix: rotate the weak secret in Netlify UI to a high-entropy value (user action — never commit it).
- Keep tool-local caches (`.claude/`, `.opencode/`) OUT of git; canonical skills live in `.agents/skills/` (already in `SECRETS_SCAN_OMIT_PATHS`). If a third-party doc cache is committed and collides, add its dir to `netlify.toml` `SECRETS_SCAN_OMIT_PATHS` — never paste the secret value into docs or config.
- Before PR: `git grep -l <short-secret-value>` must return only already-omitted paths.

### Prisma Best Practices (Prisma 8)
- After a contract change: `npx prisma contract emit`; migrations: `npx prisma migration plan --name <name>` then `npx prisma db migrate` (never `migrate dev`/`migrate deploy`/`db push`/`prisma generate`).
- **Prisma Guardrails**: AI agents CANNOT run reset/drop without explicit user consent. Safe: `contract emit`, `db verify`, `db sign`, `migration plan`, `db migrate` (non-prod), `db update` (disposable DB only). If blocked: STOP → INFORM → EXPLAIN → VERIFY → WAIT.
- Raw SQL must use camelCase column names as Prisma maps them (e.g. `"tradeDate"`, NOT `trade_date`). `@@map` table names vs model names differ.
- `createAll(rows)` takes only model fields; use `{ onConflict: 'skip', conflictOn: [...] }` for duplicates on a natural unique key (autoincrement PK rows cannot use it).
- `db8.transaction(async (tx) => ...)` on serverless is short-lived → use `runInChunks()` bounded-concurrency helper for large batches.
- `upsert.conflictOn` only accepts real unique constraints/PKs; a unique INDEX needs find-then-write.
- `aggregate` takes field-name strings (`a.max('id')`); grouping is `.groupBy('field').aggregate(...)`; there is no `.take()` (`.limit()`); `update` inputs have no `increment`.
### Session Management
- httpOnly + secure + sameSite:strict cookies; NEVER user data in localStorage (XSS).
- `UserSession` model tracks sessions; `cookies()` from `next/headers` wrapped in try-catch.

### Testing with Playwright (required for UI changes)
1. Start dev server (`npm run local`); test login (demo credentials); verify UI renders; check responsive (375/768/1920); check console errors; **cleanup dev server** (port 3000/3001) after.
2. **Never kill port 4096 (OpenCode web UI)** or DB ports.
3. `npx playwright-cli snapshot --filename=.playwright-cli/snapshots/test.yaml` — ALWAYS use `--filename` to avoid root junk.
4. **Debugging an error/issue → run the Playwright UI**: `npm run test:e2e:ui` (`npx playwright test --ui`) to **visually verify** the fix, reproduce the flow, step/re-run specs, and **enhance the UX**. For a one-off visible run, `npx playwright test --headed`. After any run, `npx playwright show-report` opens the HTML report (traces, console + network, per-step screenshots) to diagnose failures.
5. **Committed e2e suite** (`e2e/`, `npm run test:e2e`) is the regression guard — run it after UI/UX/screener/auth changes and before merge/PR. Deep-dive: `.agents/docs/playwright-e2e.md`.
6. **Browser quirks** (all captured in the config/specs — don't regress):
   - Desktop viewport **1440×900** — Firefox's `hidden xl:flex` header nav needs ≥1280px but Firefox measures scrollbar-inclusive, so the default 1280×720 hides it.
   - **WebKit drops `fill()` on controlled `<input type="number">`** (React restores the old value) — use click → `ControlOrMeta+a` → `Delete` → `pressSequentially()` and verify with `toHaveValue`.
   - The Next dev server is **single-threaded** — heavy TradingView scans starve parallel SSR navigations. `navigation.spec.ts` is serial with `waitForURL` + `noWaitAfter`; `retries: CI ? 2 : 1`, `workers: CI ? 1 : 2`.
   - **Never assert live NSE values** (prices/marquee/indices) — `MarqueeBanner` renders `null` when the NSE marquee is slow; assert containers/contracts instead.

### Switch Case Best Practices
Always use block scope `{}` in switch cases to avoid variable hoisting:
```typescript
switch (type) {
  case "alerts": {
    const alerts = await getAnomalyAlerts(50, false);
    return NextResponse.json(alerts);
  }
  default: {
    const data = await getData();
    return NextResponse.json(data);
  }
}
```

---

## AI Safety Guardrails for Prisma

Prisma 8 has no `migrate reset`/`db push`: `prisma db update` brings a database to the contract and asks before losing data, but it keeps rows and runs no seed steps. Never run it against production. When a command would lose data, the agent must: **STOP → INFORM → EXPLAIN (irreversible data loss) → VERIFY (explicit consent) → WAIT** for clear confirmation. Safe commands (generally allowed): `contract emit`, `db verify`, `db sign`, `migration status`, `migration plan`; `db migrate`/`db update` only on non-production with permission.

---

## MCP API (Machine Communication Protocol)

Unified endpoint for external NSE data: `POST /api/mcp` (JSON body) or `GET /api/mcp?function=...`. Optional auth via `x-api-key` header (`MCP_API_KEY` env). Response: `{ success, function, data, timestamp }`. Discovery: `listFunctions`, `help`, `describe`, `schema`. **29 functions** (v1.14.0: 22 + `getHistoricalData` added 2026-08-06 + `getIpoAnalysis`/`getIpoIssueDetail`/`getNseEvents` added 2026-08-12 + `getOptionChain`/`getFoExpiries` added 2026-08-13 + `getInvestmentIntelligence` added 2026-08-19). Caching: quotes 60s, market 2m, corp actions 5m, company info 1h. Full reference: `app/api/openapi/route.ts` (Swagger) + README.md.

Key functions: `getIndexData`, `getMarketIndices`, `getStockQuote`, `getStockChart`, `getHistoricalData` (symbol, from, to — uses backtest data chain, returns `source` + `ohlcv`), `getGainers`, `getLosers`, `getMostActive`, `getCorporateActions`, `getCorporateInfo`, `getMarquee`, `getDeals`, `getAnnouncements`, `getInsiderTrading`, `getEvents`, `getHeatmap`, `getSymbols`, `getTrends`, `getIpoAnalysis` (cached 12h), `getIpoIssueDetail` (cached 24h), `getNseEvents` (cached 6h).

---

## NSE Integration Notes

- Use `nseFetch(path, qs)` from `lib/nse-client.ts` (cookie + cache handled). Server-side proxy only; never call NSE from client.
- **Historical data endpoint**: `GET /api/historicalOR/generateSecurityWiseHistoricalData?from=DD-MM-YYYY&to=DD-MM-YYYY&symbol=SYMBOL&type=priceVolumeDeliverable&series=ALL` → `{ data: SecurityWiseHistoricalRow[] }` (fields: `CH_SYMBOL`, `CH_SERIES` EQ|BL, `mTIMESTAMP`/`CH_TIMESTAMP`, OHLC, `VWAP`, `CH_TOT_TRADED_QTY`, `CH_TOT_TRADED_VAL`, `CH_TOTAL_TRADES`, `COP_DELIV_QTY`, `COP_DELIV_PERC`). Fetcher + OHLCV mapper in `lib/nse-api.ts`; use `parseNseDate`.
- **Securities available for trading (Equity segment)**: machine CSV at **`https://archives.nseindia.com/content/equities/EQUITY_L.csv`** — the `www.nseindia.com/static/market-data/securities-available-for-trading` listing page is JS-guarded (curl returns a 404 HTML shell), use the archives host for this file. Full 2,570-scrip metadata (EQ/BE/BZ series) is committed as the generated constant `lib/services/nseScripList.ts` (`NSE_SCRIPS` / `NSE_SYMBOL_SET` / `NSE_SCRIP_BY_SYMBOL` + `isNseSymbol` / `getNseScrip` / `searchNseSymbols`), refreshed via `npm run fetch:scrips -- --write`. ISINs are `^IN[0-9A-Z]{10}$` — SME scrips start `IN9`, not `INE`.
- Rate limits respected; retry + backoff; cache with TTL. See `.agents/skills/nse-integration/SKILL.md` + `.agents/skills/nse-integration.md`.

## Documentation Workflow Skill

- **`docs-workflow`** (`.agents/skills/docs-workflow/SKILL.md` + `.agents/skills/docs-workflow.md`) — how to create feature plan files (`docs/designDoc/ph<NN>-*.md`), publish GitHub wiki pages (`TradeNext.wiki.git`), and apply the mandatory repo doc updates (AGENTS.md version table, CHANGELOG, TODO, Primer, Lessons, agent-memory, swagger/OpenAPI). Load this skill before any documentation work.


<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
