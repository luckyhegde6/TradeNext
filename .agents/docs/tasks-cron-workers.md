# Tasks, Cron & Workers

> TradeNext runs a **self-hosted background job system** (no external queue service). A long-lived Node process on the server runs two loops: a **worker engine** (polls the `worker_tasks` queue every 5s) and a **cron scheduler** (checks `cron_jobs` every 60s). The worker engine **auto-starts lazily** on the first admin GET to `/api/admin/workers/engine`, so production cron jobs run without manual intervention.

---

## 1. System Overview

```mermaid
flowchart TD
    subgraph "Cron Scheduling (every 60s)"
        SCHED[checkScheduledJobs]
        CJ[(cron_jobs)]
        SCHED -->|"isActive && nextRun <= now"| CALC[calculateNextRun]
        CALC --> SPAWN[spawnCronTask]
        CJ --> CALC
    end

    subgraph "Worker Queue (every 5s)"
        POLL[pollAndExecute]
        WT[(worker_tasks)]
        POLL -->|"findFirst pending<br/>priority desc, createdAt asc"| CLAIM[updateMany claim<br/>pending → running]
        CLAIM --> EXEC[executeTask]
        EXEC --> RESULT[update task<br/>completed/failed]
    end

    subgraph "Entry Points (spawners)"
        API1[POST /api/admin/workers]
        API2[POST /api/admin/cron]
        API3[Upload / CSV processing]
        API4[Admin actions: runNow / retry / cancel / delete]
    end

    API1 --> SPAWN
    API2 --> SPAWN
    API3 --> SPAWN
    API4 --> POLL

    subgraph "Observability"
        HB[Heartbeat 60s<br/>worker_status]
        EV[TaskEvent timeline]
        WL[Worker file logs / DB logs]
    end

    EXEC --> HB
    EXEC --> EV
    EXEC --> WL
```

### Key facts
| Aspect | Value |
|--------|-------|
| Worker poll interval | **30s** (`startWorker(30_000)`; was 5s; DB-down backoff ×2 → 300s cap; `WORKER_POLL_BASE_MS`) |
| Scheduler | **in-process `node-cron`** daemon (`startCronDaemon`), UTC, + **5-min resync + `catchUpMissedCronJobs` + `ensureDailyRecommendationRan`**; `syncCronJobs` re-registers when expression OR `config.timezone` changes; per-job timezone, default UTC; legacy `checkScheduledJobs`/`startScheduler(60s)` **removed** |
| Heartbeat | worker 5-min SQLite + stateful Prisma + 4-min task-busy; cron-daemon 15-min; leader 5-min (`LEADER_HEARTBEAT_MS`), `LEADER_STALENESS_MS=10min` |
| Task categories | `cron` / `async` / `regular` |
| Task statuses | `pending` → `running` → `completed` \| `failed` \| `cancelled` |
| Priority | 1–10 (higher = more urgent), default 5; cron tasks default 7 |
| Max retries | Default 3 (field `maxRetries`); **main `pollAndExecute` does NOT auto-retry; stale `running`→`failed`; my C3 stale `pending`→`failed`; only `/api/admin/workers/execute` `PUT failed` requeues `pending`+`retryCount++` if `retryCount<maxRetries`; admin `PATCH retry` manual** |
| Worker ID | `worker-<hostname>-<pid>` |
| Auto-start | On first GET to `/api/admin/workers/engine` (lazy init; admin session); instrumentation + `watchLeaderRole` |
| Stale `pending` (C3) | `PENDING_STALE_MS` (default 1h, `0` disables) → `failed`, not requeue; inside `reapStaleWorkerTasks`/`maybeReap` (needs live worker + DB) |
| Task timeout (C2) | `TASK_TIMEOUT_MS` (default **240min**, env; **bounded `Promise.race`, cannot abort in-flight Prisma/HTTP**; `STALE_MS=45min` env) |
| Leadership (C1) | **fail-closed `failOpen:false`** worker/cron; default `failOpen:true` other callers; atomic `updateMany` claim is real single-execution gate |

---

## 2. The Three Loops (`lib/services/worker/worker-engine.ts`)

### 2.1 Worker polling loop (`startWorker(30000)`)
```mermaid
sequenceDiagram
    participant W as WorkerEngine
    participant DB as PostgreSQL
    participant Svc as executeTask

    loop every 30s
        W->>DB: findFirst worker_tasks where status=pending<br/>order priority desc, createdAt asc
        alt no task
            W-->>DB: (nothing)
        else task found
            W->>DB: updateMany id=X AND status=pending<br/>→ running, assignedTo=WORKER_ID
            alt updateMany count == 0 (stolen by another node)
                W-->>DB: skip (atomic claim failed)
            else
                W->>W: updateHeartbeat(busy, task.id) + taskLogger.info
                W->>Svc: executeTask(taskId, taskType, payload)
                Svc->>Svc: switch(taskType) → handler
                Svc-->>W: { success, result | error }
                W->>DB: update task → completed/failed + result/error + completedAt
                W->>W: updateHeartbeat(idle) + taskLogger.info
            end
        end
    end
```

**Atomic claim**: the worker uses `updateMany({ where: { id, status: "pending" }, data: { status: "running" } })`. If another worker already claimed the task, `updateMany.count === 0` and the loop skips it. This is the multi-node safety mechanism (even though TradeNext normally runs a single instance). `pollAndExecute` is **bounded** (one atomic claim per call; `TASK_TIMEOUT_MS` `Promise.race`; can't abort in-flight; stale `running` reaped→`failed`). **BUT `GET/PUT /api/admin/workers/execute`** is a separate external-worker API — now **admin-auth** + **atomic `updateMany` claim** + `PUT status` `completed|failed`, but still **doesn't call `executeTask`/`recordSystemRunOutcome`**; full machine-secret + ledger is **Spec 42**, not done.

**Heartbeat optimization**: originally heartbeat ran every 5s → ~1,036,800 DB queries/month. Now heartbeats write every 60s, with **immediate** heartbeats on task start/end for real-time status. ~17,280 queries/month.

### 2.2 Cron scheduler loop (`startScheduler(60000)`)
```mermaid
sequenceDiagram
    participant S as Scheduler
    participant DB as PostgreSQL
    participant O as task-orchestrator

    loop every 60s
        S->>DB: findMany cron_jobs where isActive && nextRun <= now
        alt no due jobs
            S-->>DB: (nothing)
        else due jobs
            loop each job
                S->>S: build payload (default indexName per taskType)
                S->>O: spawnCronTask(job.id, {name, taskType, payload})
                O->>DB: create worker_task (category=cron, priority 7, maxRetries 3)
                O->>DB: logTaskEvent(task_created)
                O->>DB: cron_job.lastRun=now, runCount++
                S->>S: calculateNextRun(cronExpression)
                S->>DB: cron_job.nextRun = computed
            end
        end
    end
```

**`calculateNextRun` is a simple local parser** — it handles:
- Daily at HH:mm (`* * * * *` pattern with fixed hour/minute)
- Every N minutes (`*/5`, `*/15`, etc.)
- Anything else → +1 hour

> **Agent hint:** It is **not** a full cron library. If you need `0 9 * * 1-5` (weekdays) semantics, either extend `calculateNextRun` or migrate to `cron-parser`.

### 2.3 Heartbeat loop (`updateHeartbeat`)
Upserts `worker_status` with workerId, status (`idle`/`busy`), currentTaskId, memoryUsage (heap MB), cpuUsage (`os.loadavg()[0]`), lastHeartbeat. Errors are silently ignored (a dead heartbeat just means the worker is unreachable — admin UI shows it as offline).

---

## 3. Task Orchestrator (`lib/services/worker/task-orchestrator.ts`)

Central service for **spawning and tracking** tasks.

| Function | Creates | Category | TriggeredBy | Default priority |
|----------|---------|----------|-------------|------------------|
| `spawnCronTask(cronJobId, opts)` | WorkerTask linked to CronJob | `cron` | `cron` | 7 |
| `spawnAsyncTask(opts)` | WorkerTask | `async` | `upload` (customizable) | 5 |
| `spawnRegularTask(opts)` | WorkerTask | `regular` | `admin` (customizable) | 5 |
| `logTaskEvent(taskId, type, msg, meta)` | TaskEvent row | — | — | — |
| `getTaskWithEvents(taskId)` | Read: task + event timeline | — | — | — |
| `getTaskStats()` | Read: grouped stats by category/status | — | — | — |

**TaskEvent types**: `task_created`, `task_started`, `task_completed`, `task_failed`, `task_cancelled`, `task_retried`, `alert_triggered`, `csv_row_processed`, `notification_sent`, `data_synced`.

---

## 4. Task Types & Handlers (`lib/services/worker/worker-service.ts`)

`executeTask(taskId, taskType, payload)` is a **big switch**. Each case calls a private handler:

| taskType | Category | Handler | What it does |
|----------|----------|---------|--------------|
| `stock_sync`, `data_sync` | cron | `executeStockSync` | Fetches index stocks (default `NIFTY TOTAL MARKET`), `syncStocksToDatabase` |
| `corp_actions`, `corp_actions_fetch` | cron | `executeCorpActionsSync` | Parses NSE purposes (dividend/bonus/split/...), upserts `corporate_actions` (unique `symbol_actionType_exDate`) |
| `market_data`, `market_data_fetch`, `historical_sync` | cron/async | `executeMarketDataSync` | Upserts `stock_snapshots` per stock (unique `symbol_capturedAt`) |
| `alert_check` | cron | `executeAlertCheck` | Batch-checks `UserAlert` (price_above/below) + system `Alert` vs `stock_snapshots`; triggers + notifies |
| `screener` | cron | `executeScreener` | Filters last-24h snapshots by payload filters; saves to `screener_results` |
| `screener_sync` | cron | `executeScreenerSync` | Full daily TradingView scan snapshot |
| `recommendations` | cron | `executeRecommendations` | → `runDailyRecommendations()` (see [Daily Recommendations Engine](./daily-recommendations-engine.md)) |
| `recommendation_performance` | cron | `executeRecommendationPerformance` | → `checkRecommendationPerformance()` |
| `events_fetch` | cron | `executeEventsSync` | Fetches NSE event calendar |
| `news_fetch` | cron | `executeNewsSync` | Stub — "not fully implemented yet" |
| `announcement_fetch` | cron | `executeAnnouncementsSync` | Fetches corporate announcements |
| `csv_processing` | async | `executeCsvProcessing` | `runIngestion(filePath)` → daily_prices |
| `password_reset` | regular | `executePasswordReset` | Increments user `tokenVersion` to invalidate sessions |
| `notification_broadcast` | regular | `executeNotificationBroadcast` | Creates notifications for all users or one user |
| `announcement_mgmt` | regular | `executeAnnouncementMgmt` | Create/deactivate `admin_announcements` |
| `maintenance`, `cleanup` | regular | `executeMaintenance` | Deletes old completed/failed tasks, task events, API logs (default 30 days) |
| `fscore_calc` / `fscore_batch` / `fscore_single` | regular | `executeFScoreCalculation` etc. | Piotroski F-Score (9-criteria, simplified) |

Each handler: logs start, runs, logs `task_completed` / `task_failed` events, returns `{ success, result | error }`. Unknown task type throws → `task_failed`.

---

## 5. Admin API Surface

### `/api/admin/workers` (nodejs runtime, admin-only)
| Method | Purpose |
|--------|---------|
| `GET` | List tasks (filter by status/taskType/taskCategory), task detail with events (`?taskId=`), stats |
| `POST` | Create task — Zod-validated (`workerTaskSchema`): name, taskType (enum of all 24 types), category, priority, payload, maxRetries, cronJobId, etc. |
| `PUT ?id=` | Update status/result/error (with timestamp side-effects) |
| `DELETE ?id=` | Hard-delete a task |
| `PATCH` | Actions: `runNow` (pending/failed; synchronous `executeTask` in request; Netlify-time-bounded; long tasks unsafe; prefer async `POST /api/admin/workers/trigger`), `cancel` (pending/running), `retry` (failed; synchronous), `delete` |

> **Note:** `runNow` and `retry` call `executeTask` **synchronously in the request** — they don't wait for the worker loop. Useful for admin one-off runs but long tasks will block the HTTP response.

### `/api/admin/workers/engine`
- `GET` → **auto-starts** the worker + scheduler (lazy init via module-level `autoStarted` flag), returns `{ isRunning, workerId }`.
- `POST { action: "start" | "stop" }` → start/stop both loops.

### `/api/admin/workers/logs`
- Read worker file logs (per task) or DB logs.

### `/api/admin/cron`
- CRUD for `cron_jobs` (name, description, taskType, cronExpression, isActive, config).

---

## 6. Design Reasoning

### 6.1 Why self-hosted polling instead of a queue broker (Redis/BullMQ)?
TradeNext targets **serverless platforms (Netlify/Vercel) and single VPS** with minimal external dependencies. A DB-backed queue:
- Works on serverless cold starts (the engine starts on first admin hit).
- Needs no extra infra (no Redis). Docker Compose has Redis for local, but prod doesn't require it.
- Trade-off: polling adds latency (30s max) and DB query load — mitigated by the heartbeat reduction (§2.1) and the claim-by-`updateMany` pattern.

### 6.2 Why `updateMany` claim for task pickup?
`findFirst` + `updateMany({ where: { id, status: "pending" } })` gives **atomic, compare-and-swap style claiming**. Two worker nodes polling simultaneously can't double-run a task: only one `updateMany` wins. **C1** hardens leadership (`failOpen:false` worker/cron); this atomic claim remains the real single-execution gate. **`GET /api/admin/workers/execute`** now also uses atomic `updateMany` + admin auth (previously `update`-by-id, no auth).

### 6.3 Why lazy auto-start on `/admin/workers/engine` GET?
Production cron jobs must run without anyone clicking "Start". The first admin request to the engine endpoint boots both loops. The `autoStarted` module flag prevents double-start. **Caveat:** on fully serverless platforms (Netlify Functions), long-lived `setInterval` processes may be killed between requests — the engine is reliable on a persistent Node host (VPS, always-on server), which is the deployment model for the worker/cron features.

### 6.4 Why default `indexName` injection in cron scheduling?
Different task types need different indices (`stock_sync` → NIFTY TOTAL MARKET, `corp_actions` → NIFTY 50). Rather than trusting every cron config, the scheduler **injects the default** if the payload doesn't specify one. This is also the fix behind v1.12.1.

---

## 7. Failure & Recovery Paths

| Failure | Behavior |
|---------|----------|
| Worker loop throws | Logged (`worker loop error`), loop continues next tick |
| Task handler throws | Task → `failed` + error; `task_failed` event; file/DB log |
| Task claimed by another node | `updateMany` count 0 → silently skip |
| Heartbeat write fails | Ignored (logging only) |
| Cron job spawn fails | Logged (`Failed to spawn task for cron job`), next run still scheduled |
| Retry | Admin `PATCH retry` resets status → `pending`, `error=null`; re-executes immediately (synchronous); `/api/admin/workers/execute` `PUT failed` requeues `pending`+`retryCount++` if `retryCount<maxRetries` |
| Stale `running` | `reapStaleWorkerTasks` (45min, liveness-aware, skipped if DB down) → `failed` (not requeue); `TASK_TIMEOUT_MS` `Promise.race` (can't abort in-flight) |
| Stale `pending` (C3) | `PENDING_STALE_MS` (1h, `0` off; read-then-write; status re-asserted; no ledger) → `failed`, not requeue; needs live worker |
| Stale tasks | `maintenance`/`cleanup` task deletes completed/failed/cancelled tasks + events + API logs older than N days |

---

## 8. Agent Hints

- **New task type** = 3 edits: add a `case` in `executeTask`, add it to the `workerTaskSchema` enum in `app/api/admin/workers/route.ts`, and (if scheduled) a cron preset/config.
- **Always `export const runtime = "nodejs"`** on admin routes using Prisma (`app/api/admin/workers/route.ts` does).
- Dynamic `import()` inside handlers avoids circular dependencies (e.g. worker-service → dailyRecommendationService).
- The heartbeat is now 60s — if you add real-time "worker busy" UI, trigger `updateHeartbeat("busy", task.id)` on claim (already done) rather than waiting for the interval.
- `os.loadavg()` is **not available on Windows** (returns `[]`) — memory is fine, CPU shows `0`/undefined locally. Do not depend on it on Windows dev boxes.
- Zod validation uses `z.record(z.string(), z.unknown())` for payloads — JSON objects only, no arrays at the top level.


---

## 10. Netlify production scheduling migration (Spec 42)

> **2026-12-07 update:** the scheduled/background chain is back in the repo on Prisma 8 and is 38 MB bundled (`worker-dispatch` 5-min schedule → `worker-runner-background` 13-min runner in `lib/services/worker/netlify-runner.ts`). `WORKER_DISPATCH_SECRET` is set in the Netlify env (functions scope). Deploy is user-controlled; the "not yet enabled" gates below still describe what is not proven in production.

The in-process `node-cron` and `startWorker()` loops remain the supported mode for a persistent Node process (local development and any explicitly provisioned persistent host). They are **not** the target production wake-up mechanism on Netlify.

### Intended Netlify model

1. A standalone Netlify Scheduled Function runs on a UTC five-minute schedule. It does not query Prisma or execute work; it only invokes a protected Background Function.
2. A standalone Netlify Background Function (filename suffix `-background`) validates `WORKER_DISPATCH_SECRET` and a fixed small envelope. It acquires the database-backed runner lease with fail-closed semantics.
3. The runner uses the existing `CronJob.nextRun` and WorkerTask records as the source of truth. It recovers due cron jobs and claims at most one task at a time through the existing atomic pending→running update.
4. The runner stops claiming before its 15-minute platform deadline. A task that cannot safely finish in the remaining budget is deferred, not claimed and then abandoned.
5. Long-running work (Daily Recommendations is known to run 25–35 minutes) must be divided into durable, idempotent coordinator/batch/finalizer tasks before it is eligible for serverless execution.

### Runtime limits and testing

- Scheduled Function: maximum 30 seconds.
- Background Function: maximum 15 minutes; target runner budget is 13 minutes to leave recovery headroom.
- Scheduled functions fire automatically only on published deploys. Branch deployments must be tested by manually invoking the function through Netlify UI or `netlify functions:invoke`.
- Use standalone Netlify Functions. Do not add new scheduled/background Next.js API routes; the current Netlify Next.js runtime migration guidance deprecates those advanced route forms.
- Keep `WORKER_DISPATCH_SECRET` server-side only. Never place its value in source control, logs, client bundles, diagnostics or example files.

### Reliability gates — not yet enabled

- The existing WorkerStatus leader row has no fencing token/lease expiry. A safe serverless lease design must prove that an expired/stalled invocation cannot continue writing after takeover.
- WorkerTask has no durable checkpoint/idempotency key for AI batch work. CronJob.name is not unique. If safe uniqueness/fencing/checkpoint semantics require a Prisma schema change, get explicit approval before adding a migration.
- Existing leader election currently fail-opens to local leadership when PostgreSQL is unavailable. Serverless runner acquisition and renewal must fail closed, while existing persistent Node behavior remains unchanged.
- Preserve the SQLite-first invariant introduced in PR #154: boot hydration is separate from recurring SQLite→Prisma outbox push; no periodic full Prisma→SQLite pull is to be reintroduced.
- WorkerTask completion and external Google Sheets/Telegram publish outcomes are separate facts. Keep exporter delivery ledger and task timelines distinct.

Refer to `.agents/specs/42-durable-netlify-worker-cron.md` and `.agents/plans/42-durable-netlify-worker-cron.md` for the complete requirements, solutions, phase sequence, approval gates and verification plan. This section describes the target architecture; it does not claim implementation or deployment is complete.
