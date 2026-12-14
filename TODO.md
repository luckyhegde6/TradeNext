# TradeNext Implementation TODO

> **Reference:** See `.agents/PRD.md` for detailed product requirements and `.agents/TODO.md` for implementation checklist

## Prisma-8 transitional runtime + shared DB guard (v3.64.0 draft; Spec 44; hybrid not pure Prisma 8; no prod; not tested)
- [x] Doc-writer verification corrections: actual pins + code checked; `@prisma/extension-accelerate` `^3.0.1`; `prisma@^8.0.0-rc.34`; `contract`, not `prisma7Schema`; `db8.orm.public`, `db8.raw`, `db8.close()`; `P2021`/`P2025` not remapped in `lib/db-utils.ts`/`lib/db-guard.ts`; `P2002`+`23505` benign no rewrite; `lib/prisma.ts` exports corrected; `getMigrationUrl` actual `DIRECT_URL || getDatabaseUrl()`. No code; no API/OpenAPI; no schema/package/env/prod; not tested.
- [x] Native `prisma/contract.prisma`; `prisma.config.ts` `definePrismaConfig`/`ormConfig`; `contract emit`→`prisma/generated`; no `prisma generate`/`migrate deploy`/`db push`/`validate`. Prisma CLI `^8.0.0-rc.34`, `@prisma/orm-postgres` `^8.0.0-rc.24`, Prisma-7 `@prisma/client`/`@prisma/adapter-pg`/`@prisma/instrumentation` `^7.10.1` + `@prisma/extension-accelerate` `^3.0.1` retained. No schema/package/env/prod change.
- [x] Dual runtime `prisma`/`db` + `prisma8`/`db8`; shared `lib/db-guard.ts`; raw `lib/db-raw.ts`; `lib/json-types.ts`; `lib/db-utils.ts` Prisma-7+8 shapes; `P2002→23505`; `Decimal→string`; `lib/sqlite.ts` unaffected; no `prisma db migrate` Netlify. **Not tested.**
- [x] Partial call-site migration (Phase 3); **not pure Prisma 8; not production-cutover.** Docs: `docs/designDoc/ph44-prisma-8-upgrade-design.md`, `.agents/docs/prisma-8-upgrade.md`, `.agents/docs/prisma-8-call-site-migration.md`, `.agents/specs/44-prisma-8-upgrade.md`, `.agents/plans/44-prisma-8-upgrade.md`, `.agents/changelog/versions-v3.64.md`.
- [x] Complete Option A: all `prisma.<model>` call sites → `db8.orm.public.<Model>`, raw via `lib/db-raw`, `$transaction` → `db8.transaction`, seeds/scripts/mocks ported, Prisma-7 packages removed, single runtime. Verified locally 2026-12-07 (v3.64.2): tsc clean · Jest 139/139 · lint 0 errors · quickbuild 198/198 · seed OK · `db verify` pass.
- [ ] Full parity audit (OTel spans, cache middleware, error remap, `null→HOLD` API mapping, `runInChunks`); partially covered by `lib/db-guard.ts` + tests, **not fully audited.**
- [ ] Migration rehearsal non-prod + production cutover **separate explicit approval**; `DATABASE_URL`+`DIRECT_URL` direct non-pooled; backup; rollback; no `prisma db migrate` Netlify; no `prisma db update` prod; **not done.**
- [ ] Full verification (`npm ci`, `prisma contract emit`, `tsc`, `npm run test`, `npm run lint`, `npm run quickbuild`, `db verify`, Playwright, Netlify preview); **local tsc/test/lint/quickbuild/db verify done 2026-12-07; Playwright + Netlify preview not re-run.**

## ECC contribution-review wiring (v3.63.1; docs/skills only; not tested)
- [x] Wire `ecc-contribution-review` + `skill-host-compat` + `writing-skills` + `ecc-conventions` + `gh-helper` + `cloudflare-security-audit` + `verification-loop` on `gh-helper`. No `.opencode/skills`; no nested; no `experimental.subagent_depth`; no package/schema/env/prod; no auto `gh`. `.agents/agents/gh-helper.md`, `.opencode/opencode.json`, `.agents/AGENT-SKILL-MATRIX.md`, `AGENTS.md`, `.agents/CHANGELOG.md`, `.agents/changelog/versions-v3.63.md`. No commit.

## Worker/cron durability (v3.62.1, SRE; no schema/pkg/prod; no commit/deploy)
- [x] C1 fail-closed leadership worker/cron (`failOpen:false`, default kept, atomic `updateMany` gate). 
- [x] C2 `TASK_TIMEOUT_MS` env (default unchanged 240min; bounded; cannot abort in-flight; stale `running` reaping; NOT lowered). 
- [x] C3 `PENDING_STALE_MS` stale-`pending`→`failed` (1h,`0` off,not requeue,no ledger,live-worker). 
- [x] C4 `pollAndExecute` bounded confirmed. 
- [x] `GET/PUT /api/admin/workers/execute` admin auth + atomic claim + `zod completed|failed` + retry kept. 
- [x] `GET /api/admin/workers/status` `take` cap. 
- [x] S1 docs + OpenAPI. 
- [ ] **S2/S3:** Spec 42 durable Netlify scheduled+background + **fencing schema** + **chunking** (`recommendations`,`historical_price_sync`,`recommendation_performance`,swing,`deploy_prep`,`google_sheets_rescan`) + async `runNow` + `recordSystemRunOutcome` on `/execute` + reduce admin-poll/leader ops — needs explicit schema/spec approval + can't verify prod. 
- [ ] **S0:** live prod DB hold/op-budget + `DATABASE_URL`/`DIRECT_URL` pooling + `SELECT 1` + `registeredJobs=5` + no leader flapping + confirm `tradenext6`→`TradeNext/Tradenext` + concrete `$BASE`+admin. 

## Quick Reference

### Chartink Decision Engine scan increment (v3.64.16 draft; 2026-12-14; branch `feature/admin-tuning-analytics`)
- [x] Four Decision Engine Chartink templates in `lib/services/chartink-scans/decision-engines.json` (`ENGINE_SWING_BUY`, `ENGINE_SWING_SELL`, `ENGINE_INTRADAY_SHORT`, `ENGINE_BTST_BUY`), registered as the "Decision Engine Scans" category.
- [x] Shared Chartink session `lib/services/chartinkSession.ts` (cookie jar `XSRF-TOKEN` + `ci_session`, 10 min; `chartinkFetch` one 419/403 refresh-retry + one 429 `Retry-After` retry cap 5s) used by `chartinkScanService`, `chartinkBacktestService`, `chartinkService`.
- [x] Decision Engine Scan Workflow tab: engine dropdown, run now with IST window guards, results table + selection, prediction preview (`ready`/`reduced`/`unavailable`) persisted in `ChartinkScreenerResult.raw`, confirmed publish (`StockRecommendation` + one manual Today's Picks run + one Telegram broadcast, idempotent).
- [x] Live validation 2026-12-14: Swing BUY 8, Swing SELL 227, Intraday SHORT 37, BTST BUY 15 matches; Chartink UI flow returned the same 8 symbols as the API for Swing BUY (same set, ordering differs). Lesson 197 (XSRF cookie pair). Visual spec `docs/explainers/specs/56-chartink-engine-scan-visual-spec.html`.
- [x] Verified (observed 2026-12-14): `npx tsc --noEmit` clean; full Jest **186/186 suites, 2477 passed, 4 skipped, 0 failed**; `npm run lint` 0 errors (warnings only); `npm run quickbuild` **212 static pages**.
- [ ] **Open, not fixed:** Chartink webhook receiver not built; dedicated `EngineScanConfig`/`Run`/`Result` tables not built; concurrent confirmed publishes could double-send; remote-DB migration incident still awaiting the owner's decision.

### Specs 54 + 55 + visual-explainer system (v3.64.15 draft; 2026-12-13; branch `feature/admin-tuning-analytics`)
- [x] **Spec 54:** scope-keyed tuning KV, per-scope versions, scoped rollback; fail-safe 60s runtime snapshot consumed by `fallbackAnalysis`/`recommendationLevelEvaluator` with explicit scope; analytics + drilldown admin routes; tuning UI Daily/Swing cards, line chart, drilldown, value presets, version history, Swing predictions/frequent stops/signals table.
- [x] **Spec 55:** NSE mover routes (`volume-gainers`, `price-band-hitters`, `52-week-high`) + normalizers/tests/OpenAPI; `/markets/analytics` market overview (quote header, mover band, NSE chart deep links, RSS news, fake fallbacks removed); market scan (`MarketScanSlot`/`MarketScanItem`, prediction service, `market_scan` cron `0 4,7,10 * * 1-5` UTC, worker task + runtime budget, admin cards/drilldown/selection/confirmed posting to `StockRecommendation` + market watch + Today's Picks + Telegram); dashboard market watch widget + public `/api/market-watch`; admin stock-recommendations Zod.
- [x] **Visual explainer system:** `.agents/skills/visual-explainer`, `.agents/agents/visual-explainer.md` wired in `opencode.json`; 63 spec explainers + index under `docs/explainers/specs/`; explainer images WebP; template + README.
- [x] Verified `npx tsc --noEmit` clean; full Jest **180/180 suites, 2403 passed, 4 skipped, 0 failed**; `npm run lint` 0 errors (warnings only); `npm run quickbuild` **211 static pages**; local migration `20261212T2246_add_market_scan` on **LOCAL Docker only** (`migration status` Up to date).
- [ ] **Open findings (recorded, not fixed):** Telegram deliveries page reads `AuditLog` instead of `OutboundNotification` + breadcrumb always Overview; dead `/auth` breadcrumb 404; production `/api/admin/recommendations` ~7.3s and stale since 2026-12-10.
- [ ] **Incident:** first `prisma db migrate` resolved `.env` and applied the additive scan migration to remote db.prisma.io; no data altered, no rollback attempted (Lesson 196). Production cutover still requires explicit approval.

### Spec 51 admin worker-console resilience (v3.64.14 draft; 2026-12-13)
- [x] Foundation `resilientAdminFetch` + `ResilientPanel`/`StatusBadge`; independent panels on tasks/workers/cron; per-panel retry + last-known; live engine badge; two-step controls; explicit daemon states; 401 redirect to `/auth/signin?expired=1` + "Login expired".
- [x] Q4 async Run Now: requeue + **202 `{queued:true}`**, no in-request `executeTask`; worker suites 4/4.
- [x] Q5 baseline mirror fallback on DB-unavailable (fresh 5-min mirror; source/age headers; no zero-as-truth); Q6 no aggregate endpoint; Q8 workers backoff preserved; Q9 literal badge kinds.
- [x] Verified Jest **163/163 (2259+4; 0 fail)**; `tsc` clean; lint 0 errors; quickbuild 204/204.
- [ ] **Q1 idle semantics** still open (neutral states). Q3 leader freshness not combined. Workers page has no component test. `X-Data-Age-Ms` is 0 because freshness API is boolean-only. Mirror date fields may be strings.

### Spec 50 implementation + Performance tab fixes + explainer docs (v3.64.13 draft; 2026-12-12)
- [x] Decision Engine Tuning implemented: `lib/services/decision-engine-tuning/*`; 5 admin routes; audit tags; `/admin/decision-engine-tuning` UI with `select`/`slider`/`input`/`chart`; Chrome e2e **3 passed**; screenshots + explainer; WebMCP read-only tools. Persistence transactional `forUpdate` version check; stale → 409; flag default disabled; rollback as new version. Verified core unit **23/23**, routes **19/19**, Jest **154/154**, tsc, lint 0 errors, quickbuild **204/204**. No schema/package/env/prod; no production write.
- [x] Performance tab bugfixes: rounded confidence; `analysisMode` column + chip; `tracking` filter queries `active` + `tracking`; `active`/`expired` badges; admin active count; swing tracker cache invalidation. TDD RED→GREEN; targeted **97/97**; full gates green.
- [x] Explainer documentation: `docs/explainers/user-pages-and-apis.html` (37 pages/128 routes), `admin-pages-and-apis.html` (35 pages/78 admin route files), `platform-capabilities.html` (8 groups), `index.html`. Source-verified; no fabricated screenshots.
- [x] **Behavior changes:** Spec 53 approved + implemented (same-day `includeToday`, per-run promotion, 90-day expiry, `scope=swing` read surface).
- [x] **Spec 52 auth hardening:** admin guard `/api/cache`,`/api/ingest/run`,`/api/ingest/from-zip`,`/api/admin/nse/results-comparison`; signed-in guard `/api/alerts/check`; admin-role `db-health`,`db-usage`; analytics tab graceful denial. Targeted **41/41**; full Jest **155/155 (2200+4)**; tsc clean; lint 0 errors.
- [x] **Round 3 security fixes:** `DELETE /api/alerts`; `from-zip` path confinement; `workers/engine` auth-first + live state; `/api/alerts/check` per-user scoping (admin global). Targeted **5 suites/131**; full Jest **157/157 (2229+4;0 fail)**; tsc clean; lint 0 errors; quickbuild **204/204**.
- [x] **Spec 53 lifecycle/Swing surface:** same-day rows (`includeToday`), `scope=swing`, 90-day expiry, run promotion, Swing write-through, Performance scope selector/badges. TDD caveat: no RED observed in lifecycle stream.
- [ ] Remaining: symlink/realpath escape hardening for from-zip (lexical confinement only); `/api/alerts/check` still processes the user's own alerts globally for that user.
- [x] Full-page screenshot refresh: 35/35 admin + 36/37 user pages captured with compile/skeleton waits; images moved to tracked `docs/explainers/images/`; 78 references verified. `/posts/[id]` not captured (no local post).
- [x] `/portfolio/new` hook-order crash fixed: regression test RED then `useEffect` GREEN; full Jest **158/158 (2231+4)**; quickbuild **204/204**.

### Notification admin Zod/date filters + Spec50 DRAFTs (v3.64.13 draft; 2026-12-12)
- [x] `GET/PATCH /api/admin/notifications` Zod validation; invalid `from`/`to`/`limit`/body → 400; admin auth + shapes preserved. SQLite + Prisma `from`/`to` filters applied; invalid dates ignored. TDD RED→GREEN, 3 new suites, targeted 11/11; full Jest 149/149 (2129+4;0 fail); tsc clean; lint 0 errors; quickbuild 198/198; diff check. No schema/package/env/prod.
- [x] Authenticated local admin UI verified: 7 pages, 0 console errors/4xx/5xx, 0 overflow 375/1440, dark/light OK; one dev-only React canary `/` error, not on admin pages.
- [x] Spec50 `.agents/specs/50-decision-engine-tuning.md` + `.agents/plans/50-decision-engine-tuning.md` DRAFT with PROPOSED defaults, OPEN QUESTIONS, human gates; no implementation.
- [ ] Decision Engine implementation blocked on human approval of capability + spec + plan; schema/package/env/prod still need permission.
- [ ] Notification SQLite legacy non-ISO `created_at` ISO-comparison caveat not repaired; no actual row data modified.

### `spec-driven-development` skill + Spec 50 capability DRAFT (v3.64.12 draft; 2026-12-11)
- [ ] **Requested rendering `[not implemented; scope pending]`:** config + tuning page `select`, `slider`, numeric `input`, `chart`; no params/bounds/eval/chart data/route/schema invented; requires approved capability + spec + plan.
- [x] Check canonical + legacy + `.opencode` + `.claude` + Superpowers; add canonical `.agents/skills/spec-driven-development/SKILL.md`; no `.opencode/skills`; no duplicate. Register `.agents/AGENT-SKILL-MATRIX.md`. Verified `skill` **RED→GREEN** + discovery; `check-doc-sizes` + `git diff --check`. No app verification; no package/schema/env/prod.
- [ ] **Spec50 Decision Engine Tuning + notification gaps:** `.agents/specs/50-decision-engine-tuning-capability.md` DRAFT created; needs clarification + human approval. User scope production Daily + Swing; Phase B read-only analytics + sensitivity → Phase C runtime manual tuning; verified existing `OutboundNotification`, notification gaps; no schema. `OPEN QUESTIONS` blocks.
- [ ] `spec-driven-development` `.agents/specs/50-decision-engine-tuning.md`; human approval.
- [ ] `writing-plans` `.agents/plans/50-decision-engine-tuning.md`; human approval.
- [ ] **Blocked** `skill-host-compat`: `scripts/ci/validate-skill-host-compat.js` absent; no repo-native replacement; no package install.

### Scheduler timezone rescheduling (v3.64.11 draft; 2026-12-11)
- [x] `lib/services/worker/cron-daemon.ts` `syncCronJobs` `RegisteredTask.timezone`; re-register iff expression OR timezone changes; `task.destroy()` + re-schedule; default UTC; per-job `config.timezone`; system-managed non-UTC warning. Daily Recommendations `30 4 * * 1-5` UTC = `10:00 AM IST` Mon-Fri unchanged. No `catchUpMissedCronJobs`, `ensureDailyRecommendationRan`, `spawnDueCronJob`, worker, SQLite, API, telegram, schedule-value change. Regression `lib/__tests__/cron-daemon.test.ts` `re-registers when schedule timezone changes even when expression unchanged`.
- [x] Verified scheduler **57 passed**; Jest **146/146 (2118 passed /4 skipped; 0 failed)**; `npx tsc --noEmit`; `npm run lint` **0 errors**; `npm run quickbuild` **198/198**; `git diff --check`. No schema/package/env/prod; no API/OpenAPI; no production change.
- [ ] **Blocked:** production `outbound_notifications`, `cron_jobs`, `worker_tasks` query + schedule drift + triggering checks need read-only approval; approval expired undecided. Late catch-up can cause non-morning delivery; user selected only schedule correction. No production check; no production change.

### Prisma-8 `User` + production migration learnings + two verified repo fixes (v3.64.9 draft; 2026-12-10)
- [x] Append `.agents/docs/prisma-8-prod-migration.md` §12 + §13; preserve existing; no source/schema/package/env/prod; no secrets/PII; no auto git.
- [x] Update `AGENTS.md`, `.agents/CHANGELOG.md`, `.agents/changelog/versions-v3.64.md`, `Primer.md`, `agent-memory.md`, `HANDOFF.md`, `Lessons.md`, `.agents/session-todos.md`, `.agents/handoffs/active/latest.md`, `.agents/master-todo.md`, session `.agents/sessions/2026-12-10-a954e60c`.
- [x] **Facts:** `public."User"`, Prisma-8 contract/config, `DATABASE_URL`,`DIRECT_URL`, `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`, `npx prisma db verify`, `npx prisma db migrate --show`, `db sign`,`db migrate`, `migration check`, `migration list`, `migration graph`, `migration log`, `migration status`, `migration show`.
- [x] **Production blocker:** earlier reproduced `GET /api/users?paginate=true&page=1&limit=1` `500 ENOTFOUND base`; latest reproduced `500 Failed to connect to upstream database`; `GET /api/users` no query `400 Invalid query parameters`; `GET /api/admin/users` unauthenticated `401`; production `SqlConnectionError`; latest restarted logs no `ENOTFOUND base`; no recovered `SqlConnectionError`, SQLite, leader, admin, recommendations, login.
- [x] **Verified repo fixes (not deployed):** `app/api/users/route.ts` `?? undefined` + targeted **8/8**, full Jest **143/143 (2109 pass /4 skip)**, tsc clean, lint no errors, quickbuild **198/198**; `.github/workflows/prisma-deploy.yml` `build-command: npx prisma contract emit && npm run quickbuild` + pinned v5 checkout/setup-node after Prisma Cloud run `48421618278` failed at `npx prisma db migrate` `[DRIVER.CONNECTION_FAILED]`.
- [x] **Production DB connectivity restored (approved env change):** Netlify `DATABASE_URL`,`DIRECT_URL` set as write-only secrets; runtime `DATABASE_URL` set to direct `db.prisma.io` URL; final redeploy `6b1ad01399e1f020ccd93889` ready. Login + `/api/users` 200 + admin pages 200; fresh 60s Netlify logs zero DB/SQLite/leader errors. No values printed; no production schema migration/backup; local source/workflow fixes still uncommitted.
- [x] **Deploy prep HTTP 502 fix:** `POST /api/admin/db-health` now enqueues `deploy_prep` as a durable worker task and returns **202 + taskId**; worker `executeDeployPrep` owns flush + bounded mirror sync. `dbHealthRoute` suite **21/21**, full Jest **144/144**, tsc clean, lint no errors, quickbuild **198/198**.

### Daily Recommendations — no HOLD (spec/plan 46, 2026-11-30)
- [x] AI HOLD / invalid verdict is converted to a directional prediction target with `analysisMode="Prediction Targets"` (`lib/services/ai/recommendation-agent.ts`); prompt now requires BUY/SELL only.
- [x] Today's Picks shows only BUY/SELL cards; HOLD section + Hold summary card removed. New agent + component tests, headed Playwright mock (0 HOLD mentions). PR #174 (explanatory notice) closed as superseded.
- [ ] Mirror→Prisma outbox lag and API `null→HOLD` mapping remain tracked separately — not part of this behavior change.
### UI/UX audit — 2026-11-30 (headed Playwright, admin user, Chromium — AI Agents + AI Monitoring)
- [x] `/admin/ai` renders config when warm (API key Connected, Model Settings, model library) — first-load skeleton only while dev server compiles.
- [x] **CRITICAL — AI Monitoring was unusable:** `app/admin/utils/ai-monitoring/page.tsx` fetched `/api/admin/decision/monitoring` (stats+traces), removed with the Decision Engine (v3.45+). Both calls 404 → `Promise.all` rejected → no stats/tabs; error banner dumped the raw 404 HTML document. Fixed: dead decision fetches/types/tab/Clear button removed; error text now sanitized (JSON `error`/`message` or `HTTP nnn` only); auto-refresh no longer flashes skeletons. Re-verified headed: stats + Breakdown/Recent Calls render, 0 console errors, 0 HTTP 4xx.
- [x] **Admin sidebar double-highlight:** `app/admin/layout.tsx` marked `/admin` active on every `/admin/*` route (`"/admin/ai".startsWith("/admin/")`) → Dashboard + AI Agents both blue. Fixed: Dashboard item exact-match only; longest-prefix wins for nested admin routes.
- [x] **Wrong breadcrumb title:** `app/admin/utils/layout.tsx` matched `/admin/utils` by prefix before the exact AI Monitoring entry → breadcrumb read "Admin Utils". Fixed: exact match first, then longest prefix.
- [x] **Stale model text on `/admin/ai`:** helper said "Default: openrouter/free" while selector/env showed nvidia nemotron; Model Library listed only 2 built-ins although `BUILTIN_MODELS` has 3. Fixed: both derived from `config.envModel` / `config.builtinModelIds`.
- [x] **Duplicate `<main>` landmark:** root `app/layout.tsx` has `<main>`, and both admin layouts nested another `<main>` (Playwright strict-mode violation; a11y defect). Fixed: admin layout content wrappers are `<div>`.
- [x] Responsive: 375px — zero horizontal overflow on both pages. (Dark/light contrast not yet toggled in this audit.)
- [ ] **CLS `needs-improvement` (~0.10)** reported by Web Vitals on both admin pages — skeleton → content layout shift. Not blocking; deferred (needs reserved-height skeletons, separate perf pass).

### OpenRouter integration audit — 2026-11-30 (official guides + live API probes)
- [x] **OpenRouter MCP added globally** per https://openrouter.ai/docs/guides/overview/mcp-server#opencode (`opencode mcp add openrouter --global --url https://mcp.openrouter.ai/mcp`). Status `needs authentication` — user must sign in via `/mcps` → openrouter → Authenticate (dedicated 7-day key; not done by agent).
- [x] **CRITICAL — dead model catalog fixed:** old `nvidia/nemotron-3-ultra-550b-a55b:free` default 404'd (ZDR). Per user decision, `DEFAULT_MODEL` is now **`openrouter/free`** (admin config/env picks the concrete model from what's available). Builtins = `openrouter/free`, `openrouter/auto`, `google/gemma-4-31b-it:free`; editable catalog = gemma-26b only (the only 2 free tool-capable models in live catalog). `modelChain.ts` + catalog/admin tests updated; 6 stale IDs removed. Account still has **no credits**, so `openrouter/auto` will 402 until credits are added.
- [x] **Tool calling mismatch fixed:** removed the phantom `search_stocks` tool from `SCREENER_SYSTEM_PROMPT`; `get_stock_quote` now calls the real `/api/nse/stock/[symbol]/quote`. New `screenerTools.test.ts` pins prompt/tool contract + URL.
- [x] **`session_id` added:** `AIConfig.sessionId` → top-level `session_id` in Chat Completions requests (≤256 chars). Set for intelligence (`intel:<symbol>`), recommendation/swing batches, and screener agent. Enables sticky routing + grouping in OpenRouter Logs/Sessions.
- [x] **Reasoning tokens opt-in:** `AI_REASONING_EFFORT` (e.g. `low|medium|high`) sends OpenRouter `reasoning.effort`. Off by default — tokens are billed and count against `max_tokens`.
- [x] **Server tools + JSON healing opt-in (spec 45):** `AI_SERVER_TOOLS=datetime,web_search,web_fetch` → `openrouter:*` tool entries; `AI_JSON_MODE=1` → `response_format:{type:"json_object"}`; `AI_RESPONSE_HEALING=1` → response-healing plugin (use with jsonMode). All off by default; Fusion/Advisor/Subagent/Shell/Bash/Image/Apply-Patch deliberately excluded (cost + ZDR + Responses-API-only). Note: web tools bill per call and account currently has **no credits** — enable only when ready to pay.
- [x] **Real usage audited:** `directPrompt` logs `generationId` + real usage (input/output/cached tokens, cost, server-tool use) and stores it in a bounded session-keyed bridge; `trackAiCall` merges it into memory + SQLite/Prisma logs (real token counts replace caller estimates). New `aiUsageCapture.test.ts` + `llmProviderSession.test.ts`.
- [x] **Monitoring timeframe mismatch fixed:** calls fetch now sends the selected `timeframe` so the list matches the stats cards.

Current branch — **`feature/spec43-44-auth-otp-perf`** (PR #169). Spec 43 merged; Spec 44=Phase 0 only. Local Docker DB + dev verified; headed Playwright nav 8/8, alerts + Google Sheets specs green after the wait fix. No merge/deploy without explicit user request.

### UI/UX audit — 2026-11-29 (headed Playwright, demo user, Chromium)
- [x] Load time (local): `/` 1.0 s (TTFB 498 ms), `/markets/analytics` 0.5 s, `/markets/calendar` 0.5 s, `/recommendations` 0.8 s, `/news` 1.6 s — all under 2 s; no page errors.
- [x] Responsive: 375 / 768 / 1440 px — zero horizontal overflow on `/`.
- [ ] **Dark-mode control missing** — Tailwind `dark:` styles exist but no theme toggle anywhere in `app/` (`Header.tsx` has none). Add a discoverable light/dark toggle and verify contrast.
- [ ] **Staleness indicator not consistently surfaced** — `app/markets/analytics/page.tsx` defines a `Freshness` helper but never renders it; per-table "As of"/"(Updating…)" labels only appear once those SWR fetches resolve. Render a top-level freshness line on all analytics tabs.
- [ ] **Error state too thin** — `app/components/MarketAnalyticsTabs.tsx:157` renders bare `Failed to load data`; add a Retry button (repo checklist requires message + retry).
- [x] Add a committed e2e regression guard for `page.waitForURL(..., { waitUntil: 'commit' })` semantics so the WebKit nav flake cannot return. — `e2e/navigation.spec.ts` serial + `waitUntil:'commit'` + `noWaitAfter` + 60s; `proxy.ts` fix; verified headed 8/8 nav + full suite (commit `7efa5d9`).
- [x] Fixed recurring SQLite→Prisma push failure in dev log: `swing_analysis_jobs.analyzedCount` is NOT NULL but legacy mirror rows store NULL → whole chunk 23502, stranding dependent `swing_signals` (23503 FK). Sink now binds `0`; regression test in `sqlite.test.ts`.

**DONE — Spec 43 (Prediction targets & analysis mode; no "AI targets off") — MERGED (PR #156 `6343f53`; reconsidered + verified 2026-11-29)** (2026-11-15 spec; closed):
> **Goal:** always show persisted prediction/calculated targets when AI is unavailable (no "AI targets off"/targetless screener-only state), with explicit per-stock `analysisMode` = `"AI Targets"` | `"Prediction Targets"` across Swing + Daily (DB/APIs/UI/Telegram/exports/Sheets). Spec: `.agents/specs/43-prediction-targets-analysis-mode.md` · Plan: `.agents/plans/43-prediction-targets-analysis-mode.md` · Session: `.agents/sessions/2026-11-15-prediction-targets/{decisions,flow}.md`.
> **User decisions:** (1) `analysisMode` string values as above. (2) Backfill historical rows having any target/analysis as `"AI Targets"`. (3) Daily prefers BUY/SELL but may allow rare neutral HOLD in normal analysis; **fallback/prediction must never return HOLD on weak signals** (always BUY/SELL). (4) Prediction targets auto-computed on every screener-only Swing view/load. (5) Swing keeps `LONG/SHORT/OBSERVE` (with targets). (6) Per-stock mode in mixed runs. (7) Scheduled/admin performance checks (`checkRecommendationPerformance`, `checkSwingPerformance`) generate+persist missing prediction targets/mode (bounded/idempotent). (8) Telegram/admin exports/Google Sheets keep working and include mode.
> **Implemented (was "pending approval" — now done):** Prisma+SQLite+push-sink schema/migration for `analysisMode` on `DailyRecommendationStock`/`RecommendationTracker`/`SwingSignal` (+ payloads) · directional no-HOLD daily fallback + swing prediction targets · auto prediction on Swing load + no "AI targets off" UX/semantics · persist per-stock modes in daily/swing pipelines + APIs/UI/exports/Telegram · perf-check bounded prediction+mode backfill + historical AI-targets backfill · SwingSignal status/perf alignment (v3.61.0 `LONG→BUY`/`SHORT→SELL`/`OBSERVE→HOLD`) · tests + `tsc`/`test`/`lint`/`quickbuild` + local UI verification. Gates satisfied; merged. **No further Spec 43 work.**
> **Process note:** original gate "explicit approval + DB migration/backfill permission before implementation" was satisfied; retained here for audit. Merge/deploy remain user-controlled.

> Live / in-progress work is tracked in **`.agents/session-todos.md`**.
> The completed-feature Quick Reference archive moved to
> **`.agents/changelog/todo-quick-reference-archive.md`** (read on demand; not auto-injected).

**In progress — Spec 38 (RefSite-style theme refresh) + Spec 39 (Advanced Analytics) — SPEC + PLAN DRAFTED — IMPLEMENTATION PENDING USER APPROVAL (D9)**:
> **Spec 38** — RefSite-style theme: design tokens (light+dark), Outfit/Inter fonts, card/header shadows, brand glow, up/down colors, chart palette, button micro-interactions, 56px header, 1800px container. Spec: `.agents/specs/38-refsite-style-theme-refresh.md` · Plan: `.agents/plans/38-refsite-style-theme-refresh.md`. Reference: `.agents/docs/refsite-reference/README.md` (14 screenshots).
> **Spec 39** — Advanced Analytics: 5 sub-pages (Pulse, Radar, Calm, Order Flow, Liquidity). MVP = Pulse+Radar+Calm. Spec: `.agents/specs/39-advanced-analytics-dashboard.md` · Plan: `.agents/plans/39-advanced-analytics-dashboard.md`.
> **Reference assets**: `.agents/docs/refsite-reference/` — all "RefSite" naming (no original site name in codebase).

**Prior — v3.51.0 Spec 32 Prod resilience (AI quota latch · breaker-cause · degraded dedup) — CODE + TESTS + DOCS DONE — COMMIT PENDING USER (D9)**:
> **(1) AI daily free-quota latch** — NEW `lib/services/ai/quotaLatch.ts` (zero Prisma): the first `free-models-per-day` 429 latches the **UTC day**, `analyzeStocks` short-circuits with **zero HTTP calls**, self-clears at rollover/`resetAt`; surfaced via `/api/admin/ai/monitoring` + `POST {action:"clear-quota"}` + amber banner. Per-minute 429s do NOT latch. (2) **Breaker on the cause** — `isPlanLimitHoldError` narrowed to `P6003`/`"hold on your account"`/`planLimitReached`; a transient `PrismaQueryTimeoutError` no longer opens the 5-min freeze (per-query degradation kept). (3) **Cadence dedup** — `DEGRADED_DEDUP_SQL` status-agnostic + window = the job's own cadence (`cronNextGapMs`→`cronDedupWindowMs`, 60s…32d, 90-min fallback) so a completed run stops re-firing every 5-min resync (`next_run` stays static). Gates: tsc **46 exact** · Jest **138/138 (2078 pass)** · quickbuild 201/201 · Lesson 163. Detail: `.agents/changelog/versions-v3.51.md`.
**Prior — v3.48.0 Spec 27 Async Google Sheets re-scan** — rescan enqueued, not in-request (**202 `{queued,taskId}`**, type `google_sheets_rescan` #30) → no Netlify 502. Lesson 160. Detail: `.agents/changelog/versions-v3.48.md`.


**Prior — v3.47.0 Specs 25 (scheduled-execution reliability) + 26 (GS header-label fix)** — branch `fix/daily-rec-swing-cron-worker`; Spec 25 COMMITTED `480cd3b`, Spec 26 COMMITTED — MERGE/DEPLOY user-only (D9); see `.agents/changelog/versions-v3.47.md` (archived detail in `.agents/changelog/todo-quick-reference-archive.md`).

**Prior — v3.46.0 Specs 22/23/24 — MERGED into `main` via PR #134 `c0bb972` (2026-10-09); deploy user-controlled; PROD-FIX PASS same day corrected ops counter on target instance (current month, NOT lifetime) + codified MERGE/DEPLOY-ALWAYS-USER-ACTION rule (D9)**:
> (22) ops-month authority mirrors `DbHealthCheck.live_ops_month`/`last_reset` (`buildQueryConsumption`) + db-health PATCH `set_ops_counter` (zod, audit `DB_HEALTH_SET_OPS_COUNTER`). (23) SQLite mirror-writer tolerates `P2021` for GS tables; netlify build = `migrate deploy && preserve-mirror && generate && quickbuild` (production-affecting). (24) `catchUpMissedCronJobs()` `CRON_CATCHUP_WINDOW_MS=15min` (superseded by Spec 25). Gates: 10 new tests · Jest 134/134 (1979/4/0) · tsc 46 exact · lint 0 · quickbuild 199/199. Lesson 158. Detail: `.agents/changelog/versions-v3.46.md`.

**Prior — v3.44.0 Spec 02 Public legal pages (Privacy + Terms) — CODE + TESTS + BUILDS + E2E + DOCS **COMMITTED** + pushed (`fb29b16` → `66db159` → `ac24ede`, PR #133). Follow-up **sqlite quality-gate fix** (PR #133 was RED): `b8ef109`'s fail-open `applySchema` dissolved the v3.28.1 partial-init repair → fixed via strict/failOpen split (`applySchema(db, opts?)`), full Jest **1820 pass / 4 skip / 0 fail**, fixed as `4010a26` — PR #133 MERGED 2026-10-06** (2026-09-28):
> branch `feature/google-sheets-tracking` (legal commits fast-forwarded off `aba7fa6` = v3.43.0 live-verification wrap-up). NEW public static pages `/privacy` + `/terms` (no auth, **no date/effective line** per user decision):
> truthful disclosures for account/sessions, portfolio/watchlist/alerts/Telegram chat ID, contact form, audit + server logs (SQLite 14-day mirror), AI-analysis inputs (OpenRouter),
> optional admin Google Sheets export (anonymous rows only — no credentials/emails); Terms = "tool, not adviser" + NSE disclaimers + 18+ + acceptable use + "laws of India" + liability limits;
> contact `mailto:luckyhegdedev+tradenext@gmail.com`. Wiring: contact-footer + Header (desktop + mobile) links; `app/sitemap.ts` priority 0.3/monthly; `app/llms.txt` +2 entries.
> Tests: unit **6/6** + NEW `e2e/privacy-terms.spec.ts` **4/4 chromium** (1.2 min). Gates: tsc **46 exact (0 new; prod 0)** · lint **0 errors** (0 in new files) ·
> quickbuild **198/198** (+2 static: `/privacy` + `/terms` both `○`, 2.6 min — dev server killed first) · doc budget **94.3/100 KB**. **AGENTS.md v3.44.0 row DEFERRED**
> (AGENTS.md at 32,719/32,768 B cap, 49 B headroom — Lesson 142; no AGENTS.md edit this version; recorded in `.agents/changelog/versions-v3.44.md`). Lesson 150.

**Prior — v3.43.0 Spec 20 Google Sheets admin console** — COMMITTED `645cf85` + live-verification wrap-up `aba7fa6` (Lesson 149) + PUSHED + **PR #133 MERGED into `main` (2026-10-06)** — full detail: `.agents/changelog/versions-v3.43.md`.
>
> **Prior — v3.42.0 Spec 19 Google Sheets tracking** (flag-gated, fire-and-forget, append-only export of 5 event streams; **superseded by v3.43.0**; COMMITTED `a6e4e6e` + PUSHED + PR #133 MERGED) — full detail: `.agents/changelog/versions-v3.42.md`.
>
**Prior — v3.41.3 Spec 18 Laya real inference P1–P3 + real provider path** (COMMITTED 3c765b9 + docs sweep 2ac5e1f, pushed, **PR #132 MERGED `4b68e30` (2026-09-25)**; superseded by v3.43.0) — full detail: `.agents/changelog/versions-v3.41.md` §v3.41.3.
>
> **v3.41.0 / v3.41.1 / v3.41.2** (Decision Engine core + monitoring/e2e hardening + recommendations plan-limit fallbacks) are **COMMITTED** and superseded by v3.41.3. Their Quick-Reference rows were archived to `.agents/changelog/todo-quick-reference-archive.md` (v3.42.0 doc pass, Lesson 142) to keep this file inside the 32 KB per-file injected-context budget; full detail: `.agents/changelog/versions-v3.41.md` §v3.41.0–§v3.41.2.
**Prior — v3.40.5** Laya/Jev research (docs-only, superseded by v3.41.0 Laya-only) — detail `.agents/changelog/versions-v3.40.md` §v3.40.5.  
**Prior — v3.40.3** predeploy mirror-preservation guard (commit/push/PR/deploy pending user) — detail `.agents/changelog/versions-v3.40.md` §v3.40.3.  
**Prior — v3.40.0** agentic context+orchestration+harness **MERGED (PR #127) + LIVE** — detail `.agents/changelog/versions-v3.40.md`.  
**Prior — v3.39.4** context-optimisation DONE (`0430f67`,`ca56a74`) — detail `.agents/changelog/versions-v3.39.md`.

---

## Phase 4: Intelligence & Reporting — ✅ COMPLETE (v3.2.0)

**PRD:** `.agents/PRD.md`

| Feature | Priority | Effort | Status |
|---------|----------|--------|--------|
| Bug Fix — Corp Actions Price/Yield | P0 | S | [x] Fixed (v3.2.0) |
| Dividend Calendar | P1 | S | [x] Complete (v3.2.0) |
| Real-time WebSocket (SSE) | P1 | M | [x] Complete (v3.2.0) |
| Tax Reports (ST/LT Capital Gains) | P2 | L | [x] Complete (v3.2.0) |
| Portfolio Rebalancer | P2 | M | [x] Complete (v3.2.0) |
| **Telegram Bot (@tradenext6Bot)** | **P1** | **M** | **[x] Complete (v3.2.0)** |
| Options/F&O Analytics | P3 | XL | [x] Partial (v3.2.0) — Services + API + Schema, UI pending |
| AI Agent Layer (LangChain/LangGraph) | P1 | XL | [x] Complete (v3.2.0) — Screener agent + Alert agent + Admin model config with OpenRouter |

---

## Bug Fix: Corporate Actions Price/Yield (v3.2.0)

### Completed (July 18, 2026)
- **Root Cause**: Price enrichment was missing from the combined corporate actions API. Dividend yield used incorrect formula against face value instead of current price.
- **Fix**: Added price enrichment block in `app/api/corporate-actions/combined/route.ts`:
  1. Collects unique symbols from results
  2. Queries `daily_prices` with `DISTINCT ON (ticker)` for latest close price per symbol
  3. Enriches each item with `currentPrice` from price map
  4. Recomputes `dividendYield` using `(dividendPerShare / currentPrice) * 100`
  5. Graceful fallback if price fetch fails (values remain null)
- **Tests**: 190/190 pass, zero regressions

---

## Sprint 1: Quick Wins

### Feature: Dividend Calendar

**PRD Reference:** See `.agents/PRD.md` — Feature 4

A dedicated dividend calendar page showing upcoming ex-dates, amounts, and estimated income based on user holdings.

#### UI/UX Checklist — User Facing
- [x] Month calendar with dividend dots on ex-dates
- [x] Hover popup shows: Symbol, Amount, Yield, Ex-Date, Record Date
- [x] List view: Chronological, sortable, filterable
- [x] Summary cards: Upcoming count, Est. Monthly Income, Est. Annual Income, Avg Yield
- [x] Income chart: Monthly projected dividend income (bar chart)
- [x] Loading state: Skeleton loaders
- [x] Error state: Retry button
- [x] Empty state: "No dividends this month"
- [x] Responsive: Works on mobile (375px+)
- [x] Dark/light mode support

#### Admin UI/UX Checklist
- [x] Admin dividend overview: Total dividends tracked, upcoming this month/quarter
- [x] Dividend source status: Last NSE sync timestamp, total records, sync status
- [x] Manual dividend entry form: Symbol, Amount, Ex-Date, Record Date, Type (Interim/Final)
- [x] Dividend data table: All dividends with search, filter by year/status, bulk actions
- [ ] Sync trigger button: Force re-sync dividends from NSE (reuses existing NSE sync infrastructure)
- [ ] Yield audit view: See which dividends have missing prices (yield = null)
- [x] Admin nav link in `/admin` sidebar under "Market Data"

#### Implementation Checklist
- [x] `lib/services/dividendCalendarService.ts` — Fetch + enrich dividends
- [x] `app/api/dividends/calendar/route.ts` — API endpoint
- [x] `app/api/admin/dividends/route.ts` — Admin CRUD + sync management
- [x] `app/dividends/page.tsx` — Calendar page
- [x] `app/admin/dividends/page.tsx` — Admin dividend management page
- [x] `app/components/dividends/DividendMonthView.tsx`
- [x] `app/components/dividends/DividendListView.tsx`
- [x] `app/components/dividends/DividendSummaryCards.tsx`
- [x] `app/components/dividends/DividendIncomeChart.tsx`
- [ ] Tests: `lib/__tests__/dividendCalendarService.test.ts` (can be done in a follow-up)
- [x] Nav link in `app/Header.tsx`
- [x] Admin nav link in `app/admin/page.tsx`

### Feature: Real-time WebSocket (SSE)

**PRD Reference:** See `.agents/PRD.md` — Feature 1

Server-Sent Events for live price updates across the platform. Zero-refresh price updates on portfolio, watchlist, and dashboard.

#### UI/UX Checklist — User Facing
- [x] LivePriceBadge: Green/red flash on price change
- [x] Portfolio holdings show live prices (wired v3.5.1 — HoldingsTable overlay + ● Live badge)
- [x] Watchlist shows live prices (wired v3.5.1 — SSE quote overlay + badge)
- [x] Dashboard shows live market status (MarqueeBanner 30s refresh, v3.5.1)
- [x] Connection indicator: "Live" / "Reconnecting..." / "Offline"
- [x] Loading state: Previous cached price + pulsing indicator
- [x] Error state: "Connection lost, retrying..." with retry button
- [x] Fallback: Graceful degradation to polling when SSE unsupported
- [x] Responsive: Compact badge works on all screen sizes

#### Admin UI/UX Checklist
- [x] SSE dashboard: Connected clients count, symbols tracked, data rate
- [x] Connection info: Uptime, tracked symbols list, configuration reference
- [x] SSE config form: Poll interval display, batch size limit info
- [x] Market hours: Open/Closed status indicator
- [x] Admin nav link in `/admin` sidebar

#### Implementation Checklist
- [x] `lib/services/priceSyncService.ts` — Price broadcast service
- [x] `lib/services/priceCache.ts` — In-memory price store
- [x] `app/api/prices/stream/route.ts` — SSE endpoint
- [x] `app/api/admin/sse/route.ts` — SSE admin stats/config
- [x] `lib/hooks/useLivePrice.ts` — Single symbol hook
- [x] `lib/hooks/useLivePrices.ts` — Batch symbol hook
- [x] `app/components/LivePriceBadge.tsx` — Price display component
- [x] `app/admin/live-prices/page.tsx` — Admin SSE dashboard
- [x] Wire into `app/portfolio/PortfolioClient.tsx` (done v3.5.1 via HoldingsTable)
- [x] Wire into `app/components/HoldingsTable.tsx` (done v3.5.1 — live overlay + ● Live badge)
- [ ] Wire into `app/page.tsx` (dashboard) (can be done in follow-up)
- [ ] Wire into `app/Header.tsx` (market status) (can be done in follow-up)
- [ ] Tests: `lib/__tests__/useLivePrice.test.ts` (can be done in follow-up)
- [ ] Tests: `lib/__tests__/priceSyncService.test.ts` (can be done in follow-up)

---

## Sprint 2: Tax & Rebalancer

### Feature: Tax Reports (ST/LT Capital Gains)

**PRD Reference:** See `.agents/PRD.md` — Feature 2

Generate downloadable capital gains reports with correct holding period classification per Indian tax rules.

#### UI/UX Checklist — User Facing
- [x] FY selector dropdown (defaults to current FY)
- [x] Summary cards: Total STCG, Total LTCG, Tax Est. (ST), Tax Est. (LT)
- [x] Trade table: Sortable columns (Symbol, Buy Date, Sell Date, Qty, Gain, Holding Period, Type)
- [x] Color-coded: Green for gains, red for losses
- [x] Download buttons: CSV (client-side generation)
- [x] Loading state: Skeleton for summary + table
- [x] Error state: "Could not compute gains" with retry
- [x] Empty state: "No transactions in this financial year"
- [x] Special case: "No capital gains transactions" when all held > 12mo
- [x] Responsive: Table scrolls horizontally on mobile

#### Admin UI/UX Checklist
- [x] Admin tax overview: Total users with gains, aggregate STCG/LTCG, total tax liability
- [ ] User tax report viewer: Select user → view their capital gains breakdown (can be added later)
- [x] Tax rate config: PATCH endpoint for STCG/LTCG rates and exemption
- [x] FY selector: Switch between financial years for admin reporting
- [ ] Export all: Download aggregated CSV of all users' tax data (can be added later)
- [x] Admin nav link in `/admin` sidebar

#### Implementation Checklist
- [x] `lib/services/taxService.ts` — Tax computation orchestrator
- [x] `lib/services/taxCalculator.ts` — FIFO matching + holding period
- [x] `app/api/portfolio/tax/route.ts` — Tax data API
- [x] `app/api/admin/tax/route.ts` — Admin tax overview + config
- [x] `app/portfolio/tax/page.tsx` — Tax reports page
- [x] `app/admin/tax/page.tsx` — Admin tax management page
- [x] `app/components/tax/TaxSummaryCards.tsx`
- [x] `app/components/tax/TaxTradeTable.tsx`
- [x] `app/components/tax/TaxFYSelector.tsx`
- [ ] Nav link in `app/portfolio/PortfolioClient.tsx` (can be added later via portfolio nav)
- [ ] Nav link in `app/Header.tsx` (can be added later)
- [x] Admin nav link in `app/admin/page.tsx`
- [ ] Tests: `lib/__tests__/taxCalculator.test.ts` (15+ tests — can be done in follow-up)

### Feature: Portfolio Rebalancer

**PRD Reference:** See `.agents/PRD.md` — Feature 5

Define target allocation rules, visualize current vs target, get actionable trade suggestions.

#### UI/UX Checklist — User Facing
- [x] Side-by-side pie charts: Current % vs Target %
- [x] Allocation table: Category, Current %, Target %, Drift bar, Action
- [x] Drift threshold slider (1-20%, default 5%)
- [x] Trade suggestions: SELL (overallocated), BUY (underallocated) with amounts
- [x] Target editor: % inputs per category
- [x] Category management: Add/remove allocation categories
- [x] Warning: "Target sums to X% (should be 100%)"
- [x] "Unallocated" bucket for unclassified holdings
- [x] Loading state: Skeleton for pie + table
- [x] Error state: "Could not compute allocation"
- [x] Empty state: "Set your first target allocation"
- [x] Save/Load multiple allocation profiles

#### Admin UI/UX Checklist
- [x] Admin rebalancer overview: Total users with allocation configs, aggregate drift stats
- [ ] User config viewer: Select user → view their targets vs current allocation (can be added later)
- [x] Category presets: Default sector allocation templates
- [x] Drift analytics: Most popular categories across users
- [x] Admin nav link in `/admin` sidebar

#### Implementation Checklist
- [x] `prisma/schema.prisma` — RebalancerConfig model + migration
- [x] `lib/services/rebalancerService.ts` — Core computation + Prisma CRUD
- [x] `app/api/portfolio/rebalancer/route.ts` — GET allocation + suggestions
- [x] `app/api/portfolio/rebalancer/config/route.ts` — CRUD profiles
- [x] `app/api/admin/rebalance/route.ts` — Admin overview
- [x] `app/portfolio/rebalance/page.tsx` — Rebalancer page
- [x] `app/admin/rebalance/page.tsx` — Admin rebalancer dashboard
- [x] `app/components/rebalancer/AllocationPieChart.tsx`
- [x] `app/components/rebalancer/AllocationTable.tsx`
- [x] `app/components/rebalancer/TradeSuggestionList.tsx`
- [x] `app/components/rebalancer/TargetAllocationEditor.tsx`
- [ ] Nav link in `app/portfolio/PortfolioClient.tsx` (can be added later via portfolio nav)
- [x] Admin nav link in `app/admin/page.tsx`
- [ ] Tests: `lib/__tests__/rebalancerService.test.ts` (can be done in follow-up)

---

## Sprint 3: Advanced

### Feature: Options/F&O Analytics

**PRD Reference:** See `.agents/PRD.md` — Feature 3

Track F&O positions (Futures + Options), compute P&L, show option Greeks, display expiry calendar.

#### UI/UX Checklist — User Facing
- [ ] Positions table: Symbol, Type, Direction, Qty, Entry Price, Current Price, P&L, Greeks
- [ ] Option Chain Viewer: Strike, Bid, Ask, OI, Volume, IV, Greeks
- [ ] Expiry Calendar: Countdown to next expiry
- [ ] P&L Dashboard: Realized + Unrealized breakdown
- [ ] Add Position form: Symbol, Type, Direction, Qty, Price, Expiry
- [ ] Greek cards: Delta, Gamma, Theta, Vega for selected position
- [ ] Loading state: Skeleton for positions + chain
- [ ] Error state: "Could not fetch F&O data" with retry
- [ ] Empty state: "Add your first F&O position"
- [ ] Responsive: Table scrolls horizontally (many columns)

#### Admin UI/UX Checklist
- [ ] Admin F&O overview: Total users with positions, aggregate P&L, open/closed counts
- [ ] User position viewer: Select user → view their F&O positions and P&L
- [ ] NSE F&O sync: Force sync options chain data from NSE
- [ ] Contract spec management: View/edit lot sizes, expiry dates, index names
- [ ] F&O market data status: Data freshness indicator, last sync timestamp
- [ ] Admin nav link in `/admin` sidebar under "Market Data"

#### Implementation Checklist
- [ ] `prisma/schema.prisma` — Add FOPosition model + migration
- [ ] `lib/services/foService.ts` — F&O CRUD operations
- [ ] `lib/services/foPnlService.ts` — P&L + Greeks computation
- [ ] `lib/services/nse-fo-api.ts` — NSE F&O chain fetcher
- [ ] `app/api/fo/positions/route.ts` — Positions CRUD
- [ ] `app/api/fo/chain/route.ts` — Option chain data
- [ ] `app/api/fo/expiries/route.ts` — Expiry dates
- [ ] `app/api/admin/fo/route.ts` — Admin F&O overview + sync
- [ ] `app/fo/page.tsx` — F&O dashboard
- [ ] `app/admin/fo/page.tsx` — Admin F&O management page
- [ ] `app/components/fo/FOPositionTable.tsx`
- [ ] `app/components/fo/OptionChainViewer.tsx`
- [ ] `app/components/fo/ExpiryCalendar.tsx`
- [ ] `app/components/fo/FOPnlChart.tsx`
- [ ] Nav link in `app/Header.tsx`
- [ ] Admin nav link in `app/admin/page.tsx`
- [ ] Tests: `lib/__tests__/foPnlService.test.ts`

---

$1 (v3.3.0)

**PRD Reference:** See `.agents/PRD.md` — Feature 6

### Feature: Daily Recommendations Engine

AI-powered daily stock recommendations from 7 Chartink screeners with performance tracking.

#### UI/UX Checklist — User Facing
- [x] Recommendations page loads (public, no auth required)
- [x] Today's Picks tab shows latest recommendations
- [x] Stock cards show: symbol, price, change, AI recommendation, confidence, target, stop loss
- [x] Category filter pills: All, Short Term, Medium Term, Long Term
- [x] Screener source badges show which screeners found each stock
- [x] Expandable AI analysis section per stock
- [x] Stock links navigate to `/company/[symbol]`
- [x] History tab shows past recommendations with performance
- [x] Performance tracking: entry price vs current price, return %
- [x] Status badges: Active, Target Achieved, Stop Loss Hit, Expired
- [x] Dividends tab (moved from `/dividends`) works correctly
- [x] Subscribe tab shows Telegram subscription wizard
- [x] Loading state: Skeleton cards
- [x] Empty state: "No recommendations yet. Next scan at 10:00 AM IST tomorrow."
- [x] Error state: Retry button
- [x] Responsive: Works on mobile (375px+)
- [x] Dark/light mode support

#### Admin UI/UX Checklist
- [x] Admin recommendations overview: total stocks, active, performance stats
- [x] Manual trigger button: Force run daily recommendations
- [x] Run history: List of all daily runs with status, stock count, execution time
- [x] Admin nav link in `/admin` sidebar

#### Implementation Checklist
- [x] `prisma/schema.prisma` — 8 new models + migration
- [x] `lib/services/chartinkService.ts` — Chartink API + TradingView fallback
- [x] `lib/services/dailyRecommendationService.ts` — Orchestration service
- [x] `lib/services/ai/recommendation-agent.ts` — AI analysis agent
- [x] `app/api/recommendations/route.ts` — Public API
- [x] `app/api/recommendations/history/route.ts` — Historical data API
- [x] `app/api/recommendations/[symbol]/route.ts` — Stock detail API
- [x] `app/api/user/recommendations/subscribe/route.ts` — Subscription API
- [x] `app/api/admin/recommendations/route.ts` — Admin API
- [x] `app/recommendations/page.tsx` — Tabbed recommendations page
- [x] `app/components/recommendations/DailyPicksTab.tsx`
- [x] `app/components/recommendations/HistoryTab.tsx`
- [x] `app/components/recommendations/SubscribeTab.tsx`
- [x] `app/components/recommendations/RecommendationCard.tsx`
- [x] `lib/services/worker/worker-service.ts` — Implement executeRecommendations()
- [x] `lib/services/telegramBotService.ts` — Add /daily-recommendations command
- [x] `app/Header.tsx` — Replace Dividends with Recommendations
- [x] `app/admin/page.tsx` — Update admin nav
- [x] Tests: `lib/__tests__/chartinkService.test.ts`
- [x] Tests: `lib/__tests__/dailyRecommendationService.test.ts`
- [x] Tests: `lib/__tests__/recommendation-agent.test.ts`

---

## Sprint 5: Self-Heal AI + Audit Logging (v3.3.0)

**PRD Reference:** See `.agents/PRD.md` — Features 7 + 8

### Feature: Self-Heal & Self-Improve AI Agent

AI agents that monitor their own performance, auto-adjust, and learn from market outcomes.

#### Implementation Checklist
- [x] `lib/services/ai/circuit-breaker.ts` — Circuit breaker for AI provider
- [x] `lib/services/ai/performance-monitor.ts` — Degradation detection
- [x] `lib/services/ai/prediction-tracker.ts` — Accuracy tracking
- [x] `lib/services/ai/prompt-manager.ts` — Prompt versioning
- [x] `lib/services/ai/self-learning.ts` — Feed-back loop

### Feature: Comprehensive Audit Logging

Unified event stream for all system events with anomaly detection.

#### Implementation Checklist
- [x] `lib/services/unifiedEventService.ts` — Unified event logging
- [x] `lib/services/systemHealthService.ts` — System health monitoring
- [x] `app/api/system/events/route.ts` — Unified events API
- [x] `lib/audit.ts` — Add 20+ new action types
- [x] `lib/services/telegramBotService.ts` — Add event tracking
- [x] `lib/services/ai/orchestrator.ts` — Add circuit breaker

---

## UI/UX Testing Checklist (Mandatory)

### Playwright E2E — Apply to Every Feature
- [ ] Start dev server (`npm run local`)
- [ ] Test login page loads
- [ ] Login with demo credentials (demo@tradenext6.app / demo123)
- [ ] Navigate to new feature page
- [ ] Verify all UI states (loading, empty, error, data)
- [ ] Check responsive behavior (375px, 768px, 1920px)
- [ ] Verify dark/light mode
- [ ] Test form submissions and interactions
- [ ] Check console for errors
- [ ] Cleanup: Kill dev server (port 3000), never kill port 4096

### Test Credentials
| Role | Email | Password |
|------|-------|----------|
| Demo | demo@tradenext6.app | demo123 |
| Admin | admin@tradenext6.app | admin123 |

---

## Production UI/UX Audit (2026-08-06)

Playwright walkthrough of the live site (tradenext6.netlify.app) using the demo account. Homepage, login flow, mobile nav, Alerts, Watchlist, Profile, and Screener all render correctly with zero console errors. Issues found below.

### Bugs / Data Quality Issues
- [ ] **Recommendations data is stale (17 days)**: "Last updated: 19/7/2026" — the daily recommendation cron has not produced a successful run since July 19. The `runDailyRecommendations` transaction timeout (fixed locally) is the likely cause. Verify the run succeeds after the `runInChunks` fix deploys.
- [ ] **Recommendations History cards render bare "🟡" + "%"** — FIXED v3.5.1 (top-stocks API coalesces `"HOLD"`/`0`; HistoryTab renders "—" for null confidence). ~600 legacy rows now show proper HOLD badge + confidence or "—".
- [ ] **643 recommendations is too many to be useful** — top-50 cap implemented locally via `rankAndCapRecommendations` (v3.4.1); needs deploy + verified run.

### UX Improvements (non-blocking)
- [ ] History tab shows snapshot price only — display Current Price + Return % vs entry (implemented locally; needs deploy).
- [ ] Demo account on prod has no holdings (empty Portfolio) — re-seed demo holdings so the portfolio/tax/rebalancer demos work on prod.
- [x] No live-price integration in Portfolio/Watchlist tables yet (SSE hooks exist, not wired). — DONE v3.5.1 (HoldingsTable + Watchlist overlay, MarqueeBanner 30s refresh, useLivePrices loop fixed).

### Verified Working on Prod
- [x] Homepage: indices chart (1D/1W/1M/3M/6M/1Y), MA overlays, corporate announcements, upcoming actions
- [x] Login as demo user; Sign Out in user menu
- [x] Mobile nav (375px): hamburger menu shows all 12 links
- [x] Alerts page: 5 tabs (My Alerts, Alert Rules, Channels, Event History, Telegram Bot)
- [x] Watchlist empty state with CTA
- [x] Profile page: Account Info + Telegram Notifications
- [x] Screener: 2,000 stocks, live TradingView data (synced today), sort/filter/pagination

---

## Engineering Standards

All implementations must follow:
- `.agents/rules/checklist.md` — Engineering guardrails
- `.agents/PRD.md` — Product requirements
- `AGENTS.md` — Development guide

## Commands

```bash
# Setup
npm install
npm run db:up
npx prisma contract emit
npx prisma db migrate
npm run seed

# Development
npm run dev
npm run local

# Testing
npm run test
npm run lint
npx next build
```


- [ ] Plan 15: Swing AI auto-generate-once (seed-once) — first empty-state trigger runs ONE bounded AI generate; later = audited NO-OP
- [ ] **Archify (tooling):** install per https://raw.githubusercontent.com/tt-a1i/archify/main/llms.txt (confirm scope/agent + install permission), then draw codebase diagrams (https://github.com/tt-a1i/archify/tree/main)
- [ ] **Graphify (tooling):** `uv tool install graphifyy`/`pipx install graphifyy` → `graphify install` → `/graphify .` for `graphify-out/` artifacts (https://github.com/Graphify-Labs/graphify)
