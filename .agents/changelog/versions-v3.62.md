# v3.62.0 — Daily Recommendations are BUY/SELL only (spec/plan 46)

Branch `fix/daily-no-hold-picks` from `main`. User rejected an explanatory "all-HOLD" notice (PR #174 closed) and required actionable BUY/SELL picks instead.

## RCA / change
- Historic daily stock rows carried explicit `HOLD` verdicts; `recommendation-agent` mapped any non-BUY/SELL (AI HOLD, invalid, missing) to HOLD with `success:true`, so HOLDs were persisted, exported, broadcast and shown in Today's Picks.
- Prompt now requires BUY or SELL only. `analyzeBatch` replaces any HOLD with `calculateFallbackRecommendation` (directional target/stop) and labels it `Prediction Targets`, with an audit error string; all downstream consumers see actionable picks.
- Today's Picks filters to BUY|SELL and removes the HOLD section + Hold summary card. History/Performance/Swing untouched.

## Verified
TDD red→green for agent conversion (42/42 in suite) and UI (no-HOLD component test); headed Playwright with mocked BUY/SELL/HOLD payload → 2 cards, 0 HOLD mentions. `npx tsc --noEmit` clean · Jest 128 suites / 1967 pass / 4 skip / 0 fail · lint 0 errors · quickbuild 198/198. No schema/env/packages; no merge/deploy. Lesson 182.

---

# v3.62.1 — Worker/cron durability hardening (SRE): fail-closed leadership + bounded task + stale-pending + `/workers/execute` + `worker_status` read cap

No schema migration, no package, no production mutation. Continuation of investigation into "scheduled tasks stuck pending on Netlify serverless". Root cause: in-process `setTimeout`/`node-cron` not durable on Netlify + chronic DB timeouts + previously fail-open leader + pending-not-drained + un-chunked long tasks; **Spec 42 (durable Netlify scheduled+background + fencing schema + chunking) NOT implemented**.

## C1 Fail-closed leadership (worker/cron)
`lib/services/leader.ts`: `isLeader(role,{failOpen})`, `watchLeaderRole(role,handlers,{failOpen})`; thread `failOpen`→`acquireLeaderLock`+`renewLeaderLock`; **`failOpen:false`** on `watchLeaderRole("worker")`, `watchLeaderRole("cron-daemon")`, `app/api/admin/workers/engine` `acquireLeaderLock("worker"/"cron-daemon")`, `ensureDailyRecommendationRan`. Default `failOpen:true` kept (`sqlite-sync`,`degradedLeader`,…). `instrumentation.ts`. Atomic `updateMany({id,status:"pending"})` still sole single-execution gate. `lib/__tests__/leader.test.ts`,`leaderWatch.test.ts`.

## C2 Bound task execution
`lib/services/worker/worker-engine.ts`: `Promise.race` already bounded; **`TASK_TIMEOUT_MS` env, default UNCHANGED 240min** (not lowered; `recommendations` ~35min + others not chunked; can't abort in-flight Prisma/HTTP; stale `running` reaping kept; Netlify kills instance; real bound=platform kill+reap+Spec42); `STALE_MS` env.

## C3 Auto-fail stale pending
`PENDING_STALE_MS` (default 1h,`0` disables); read-then-write `status=pending`+`createdAt<=cutoff`→`failed`, `status=pending` re-asserted; not requeued; not counted in `reapedTasks`; no `recordSystemRunOutcome`; only when DB/probe ok; inside `reapStaleWorkerTasks`/`maybeReap` (needs live worker; doesn't drain; on Netlify only when warm). `lib/__tests__/worker-engine.test.ts`.

## C4 (confirm, no code)
`pollAndExecute` bounded one atomic claim per call; one task/poll; `pollOnce` reschedules 30s; "un-bounded pollAndExecute"=wrapping in serverless tick=**Spec42**, not selected.

## `GET/PUT /api/admin/workers/execute` hardening
Was **no auth** + non-atomic `update`-by-id + arbitrary `status` + requeue. Now **admin `auth()`** (`requireAdmin`, 401 before DB; **admin session, NOT machine `WORKER_DISPATCH_SECRET`; Spec42 machine path not done**); GET **atomic `updateMany({id,status:"pending"})`** + `count===0→no task`; `findUnique` after; **`zod` `status` `["completed","failed"]`** +400; failed retry/requeue `retryCount<maxRetries`→`pending`+`retryCount++`+`assignedTo=null`+`startedAt=null` preserved; `completed`; `recordSystemRunOutcome` NOT added; `executeTask` NOT called. `lib/__tests__/workersExecuteRoute.test.ts`. `app/api/openapi/route.ts` `/api/admin/workers/execute` added + `GET/POST admin` already.

## `GET /api/admin/workers/status` read cap
`prisma.workerStatus.findMany(orderBy lastHeartbeat desc)` **no limit → `take`** (default 200, `limit`≤1000); no schema; no auth change; `filterWorkers`. Prod query-insights showed ~1.6k calls/day ~1.5k rows. `lib/__tests__/workersStatusRoute.test.ts`. OpenAPI `limit`.

## Docs
`.agents/docs/tasks-cron-workers.md` (fix stale 5s/60s→30s+node-cron+5min; `checkScheduledJobs` removed; hardening; retries; no-limit→take; runNow synchronous; Spec42 §10 unchanged). 

## Verified
`npx tsc --noEmit` clean · ESLint **0 errors/89 warnings** (`npx eslint .`; changed clean) · **Jest 129/129, 1985 pass / 4 skip / 0 fail** · **`npm run quickbuild` 198/198** (after auth+OpenAPI) · git hygiene. **Not done:** schema/fencing, **Spec 42**, **chunking `recommendations`/`historical_price_sync`/`recommendation_performance`/swing/`deploy_prep`/`google_sheets_rescan`, stale-`running`→requeue**, async `runNow`, `recordSystemRunOutcome` on `/workers/execute`, reduce admin-poll/leader-probe ops, **S0 live prod/`execute_sql_query`/`registeredJobs=5`/no-flap/DB-hold/op-budget/pooling verification**, no prod `POST/PATCH`, no migration, no commit/deploy (commit pending explicit).
# v3.62.0 — Admin AI Agents + AI Monitoring UX fixes (headed Playwright audit)

Branch `fix/admin-ai-monitoring-defects` from `main@ad75661`. User request: headed Playwright visual check of `/admin/ai` + `/admin/utils/ai-monitoring`, record defects in `TODO.md`, then fix them. No schema/migration/env/package change; no merge/deploy.

## RCA / defects (visual evidence: screenshots + network/console)
1. **AI Monitoring unusable:** `app/admin/utils/ai-monitoring/page.tsx` still fetched `/api/admin/decision/monitoring` (stats + traces) in the same `Promise.all` as the AI endpoints. Those routes were removed with the Decision Engine (v3.45+). Both 404'd → `Promise.all` rejected → stats/calls/tabs never rendered; `throw new Error(await res.text())` put the raw Next 404 HTML document into the red error banner (verified: 4× 404, console errors, giant HTML text).
2. **Double-highlighted sidebar:** admin layout's `pathname.startsWith(item.href + "/")` matched `/admin` for every `/admin/*` route → Dashboard + AI Agents both blue on `/admin/ai`.
3. **Wrong breadcrumb:** utils layout `getPageTitle()` iterated `/admin/utils` before `/admin/utils/ai-monitoring`, so the breadcrumb said "Admin Utils".
4. **Stale model copy:** "Default: openrouter/free" contradicted the selected/env model (`nvidia/nemotron-3-ultra-550b-a55b:free`); Model Library named 2 built-ins although `BUILTIN_MODELS` has 3.
5. **Duplicate `<main>` landmark:** root layout provides `<main>`; both admin layouts nested another — Playwright `locator('main')` strict-mode violation / a11y defect.
6. **Loading flash:** the 30s auto-refresh called `setLoading(true)`, flashing skeletons over existing data (Web Vitals CLS ~0.10, deferred in TODO).

## Fix
- monitoring page: remove all decision types/component/state/fetches/tab/Clear button; sanitize error text (JSON `error`/`message`, ≤200 chars, else `Monitoring API unavailable (HTTP nnn)`); `fetchData(silent=false)` so only manual refresh shows skeletons.
- admin layouts: exact match for Dashboard, exact-then-longest-prefix page titles, content wrappers `<div>` (single main landmark).
- `/admin/ai`: helper + built-in list derived from `config.envModel` / `config.builtinModelIds`.
- `TODO.md`: audit section with before/after status; CLS deferred.

## Verified (fresh)
Headed Chromium: before = raw HTML error banner + 4× 404 + console errors; after = stats + Breakdown/Recent Calls tabs, correct breadcrumb, `CONSOLE_ERRORS=[]`, `HTTP_4XX=[]`, `MAIN_LANDMARKS=1`, 375px overflow 0, 2 passed. `npx tsc --noEmit` clean · `npm run test` **127 suites / 1965 passed / 4 skipped / 0 failed** · `npm run lint` **0 errors / 89 warnings** · `npm run quickbuild` **198/198** · `check-doc-sizes` OK. Lesson 179.

## Not done
CLS ~0.10 needs reserved-height skeletons (separate perf pass); no dark-mode toggle exists in the app (pre-existing TODO). Merge/deploy user-controlled.
