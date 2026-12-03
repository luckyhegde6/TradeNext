# Session 2026-12-01-worker-durability — Decisions

## Task
User: why are scheduled `worker_tasks` stuck `pending` on `/admin/utils/workers`; wants them to run on schedule/when a worker is idle, not only on page load. Provided `30Nov.log`. Then "start from S0", granted production permission, corrected topology: **prod = Netlify serverless `tradenext6`**. Then "implement whatever needed"; **approved S1 docs + `/api/admin/workers/execute` auth + ... + commit". Hard constraints kept: **no schema migration**, no package, no production mutation, no secrets, honest verification.

## Findings (verified, evidence-based)
- `pending→running` only by in-process `pollAndExecute` `setTimeout(30s)` on a live non-suspended instance + reachable Prisma + not breaker-open + worker leader. Netlify serverless: nothing durable; `catchUpMissedCronJobs` recovers *missed scheduling* on next request, not stuck `pending`, needs warm instance + DB. 
- Cron `spawnCronTask` creates `pending`, never executes. Opening `/admin/utils/workers` → `GET /api/admin/workers/engine` `autoStartEngine` + 10s page polls = workaround. 
- `30Nov.log` + Prisma query insights: chronic DB timeouts (`Connection terminated due to connection timeout`, `Accelerate probe timed out after 5000ms`, ~`ppg.verify()` 259s), `Worker DB unavailable — backing off poll`, `Skipping stale reap`, `registeredJobs=0→5`, **leader churn** (stale-claim + renew + `Lost leader lock` + previously **fail-open**), atomic claim **~122→27**, no-limit `worker_status` reads (~1.6k calls/day ~1.5k rows), admin-poll op pressure, ~122… pending, **no P6003 in window**, degraded `auto`. 
- `PATCH runNow`/`retry` **synchronous** `executeTask` in request; Netlify time-bounded; long tasks unsafe. But **`POST /api/admin/workers/trigger` already async**. 
- `GET/PUT /api/admin/workers/execute` separate external-worker API: **was no auth + non-atomic `update`-by-id + arbitrary `status` + requeue**; doesn't call `executeTask`/`recordSystemRunOutcome`. 
- `PATCH retry` synchronous + only `failed`; `retryCount/maxRetries` used only on `/api/admin/workers/execute`. stale `running`→`failed` not requeue. `PENDING` no timeout. `TASK_TIMEOUT_MS=240min` can't abort in-flight; Netlify kills instance. `recommendations` ~25-35min + `historical_price_sync` + `recommendation_performance` + swing + `deploy_prep` + `google_sheets_rescan` not chunked. **Spec 42** durable Netlify scheduled+background + fencing + chunking **not implemented**. 
- Host verified via Netlify CLI (`netlify status`, `sites:list`, `functions:list` empty) + MCP (`get-project`, `@netlify/plugin-nextjs`, `nf_team_dev`, no `[functions]`, no persistent flag, `status=ready`, no standalone fns; **v3.60.0 removed them for 250MB/Linux SSR**). **Prod=Netlify serverless; user's "persistent host" premise wrong; correction applied.**

## Decisions
- **C1** fail-closed leadership worker/cron `failOpen:false`; default `failOpen:true` kept; atomic `updateMany` claim still gate. 
- **C2** `TASK_TIMEOUT_MS` env; **default unchanged 240min**; **not lowered** (needs number + S3 chunking; can't abort in-flight); `STALE_MS` env. 
- **C3** `PENDING_STALE_MS` stale-`pending`→**failed** (not requeue); default 1h; `0` disables; read-then-write; status re-asserted; no ledger; not counted; only when DB ok; needs live worker. **Auto-fail-vs-requeue: chose auto-fail (matches current); requeue NOT implemented (needs fencing schema).** 
- **C4** confirmed `pollAndExecute` bounded. 
- **`/api/admin/workers/execute`**: add **admin `auth()`** (approved); atomic `updateMany` claim; `zod` `status completed|failed`; retry/requeue preserved; **NOT** machine `WORKER_DISPATCH_SECRET` (Spec42); **NOT** `recordSystemRunOutcome`. 
- **`GET /api/admin/workers/status`**: `take` cap (200/1000); no schema/auth. 
- **S1 docs** applied (`tasks-cron-workers.md` fix+hardening + `v3.62.1` + `CHANGELOG` + `AGENTS` + `Primer` + `agent-memory` + `Lessons` + `HANDOFF` + `TODO` + session-todos + this archive + OpenAPI). 
- **NOT implemented** (needs explicit separate approval + can't verify prod + huge): **S2/S3 schema** + **fencing** + **Spec 42** + **chunking** + async `runNow` + `recordSystemRunOutcome` on `/execute` + reduce admin-poll/leader ops. **S0 unproven** (no concrete `$BASE`+admin; **Prisma-Remote removed**; no `execute_sql_query`; can't read prod env/hold/op-budget; can't verify `registeredJobs=5`/no-flap; can't confirm `tradenext6`→this db; local quickbuild env ≠ prod). 
- **No production mutation** (`POST/PATCH`, `execute_sql_query`, migration, env, pkg). **No secrets printed.** `Prisma-Remote` removed from tools mid-session; Netlify/etc restored later. 

## Honest limits
C reduces duplicate-exec + silent-pending + DB pressure; **does NOT make Netlify serverless smooth** without S2+S3 + healthy DB + single stable leader; **S0 not complete**; C3 needs live worker + doesn't drain; C2 can't abort in-flight + default not lowered; admin-page `autoStartEngine` remains workaround. 
