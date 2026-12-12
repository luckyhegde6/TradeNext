# Spec Document — Admin Worker Console Resilience

> **STATUS: IMPLEMENTATION STARTED 2026-12-13** by explicit user instruction ("start implementing spec 51"). Technical baseline (independent panels, resilient fetch, valid idle/standby states, freshness, auth UX) proceeds with PROPOSED defaults; remaining product labels stay `OPEN QUESTIONS` and are not invented. No production claims.
> NN 51 confirmed unused before the draft.
> Evidence from read-only source inspection on 2026-12-12; `file:line` citations are from the working tree.
> Product decisions that are unknown are marked **PROPOSED** and blocked on `OPEN QUESTIONS`.

## 1. Overview

**What**: Make the three interlinked admin console pages
(`/admin/utils/tasks`, `/admin/utils/workers`, `/admin/utils/cron`) fault-tolerant and independent:
each panel fetches on its own, renders an explicit error/empty/degraded state with retry and
freshness, treats worker idle/standby/not-started as valid states, separates read-only status from
confirmed control actions, and falls back to the SQLite mirror (clearly labeled) when Prisma is
unavailable.

**Why**: Today one failed subsystem can blank or mislead a whole page, and the "engine running"
indicator is a module flag rather than live state. Evidence:
- `app/admin/utils/tasks/page.tsx:183-199` batches `/api/admin/workers` + `/api/admin/cron` in
  `Promise.all`; the catch (`:200-202`) only logs, and the page renders the empty state (`:563`).
- `app/admin/utils/workers/page.tsx:241-244` batches `/api/admin/workers` +
  `/api/admin/workers/status`; failure only drives poll backoff (`:128-133`, banner `:426-430`).
- `app/admin/utils/cron/page.tsx:81-105` fetches cron + daemon separately but silently swallows every
  failure; `/api/admin/cron` has no mirror fallback (`app/api/admin/cron/route.ts:41-51` → 500).
- `app/api/admin/workers/engine/route.ts:91` auto-starts services **before** auth (`:93`), and
  returns `isRunning: autoStarted` (`:101`), a flag set even when no leader lock was acquired
  (`:40`) and never reset by `stop` (`:74-79`).

**Scope**:
- IN: the three pages; the admin APIs they call; a proposed read-only aggregate endpoint; shared
  client fetch/panel helper; unit/component/e2e (Chrome-only) tests; docs.
- OUT: durable worker/cron execution redesign (Spec 42), leader algorithm, degraded-mode policy,
  schema/package/env/production changes, page consolidation, test weakening. See §9 and capability
  `NON-GOALS`.

**Capability plan (SRS)**: `.agents/specs/51-admin-worker-console-resilience-capability.md` —
DRAFT, **needs product clarification first**. Reuse its `CONSTRAINTS`, `IMPLEMENTATION CONTRACT`,
`NON-GOALS`, `OPEN QUESTIONS`, `HANDOFF`. Do not invent product truth.

**Depends on**: existing worker engine/cron daemon/leader/SQLite mirror only
(`lib/services/worker/worker-engine.ts`, `cron-daemon.ts`, `lib/services/leader.ts`,
`lib/sqlite.ts`, `lib/services/degradedMode.ts`). Nothing new.

---

## 2. Routes

> Existing routes are listed with their current behavior. New/changed behavior is PROPOSED.

### New Routes (PROPOSED, optional Phase 2)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin/worker-console/status` | admin (`auth()` + role) | Read-only aggregate: per-source `ok\|degraded\|unavailable` envelopes for engine, daemon, workers, tasks, cron jobs. Never 500 because one source failed. `runtime = "nodejs"`. |

### Modified Routes (PROPOSED behavior)

| Method | Path | Change |
|--------|------|--------|
| GET | `/api/admin/workers` | Add SQLite-mirror fallback (`getWorkerTasks`/`getCronJobs` per `lib/sqlite.ts:419,425`) with `source`/`stale` metadata, or return a structured partial payload instead of a bare 500. Exact shape OPEN QUESTION (keep existing fields for compatibility). |
| GET | `/api/admin/workers/engine` | Move auth before any side effect; return live state (`running/idle/standby/not-started/unknown`) instead of `autoStarted`; either remove auto-start from GET or document it (OPEN QUESTION 2). |
| GET | `/api/admin/cron` | Add SQLite `cron_job` mirror fallback (`lib/sqlite.ts:419`) gated by `isControlMirrorFresh` (`:504-507`), with `source`/age metadata. |
| GET | `/api/admin/cron/daemon` | Keep current tolerant behavior; add explicit `state: live\|stale\|stopped\|unknown` and `source` fields alongside existing `running`. |
| GET | `/api/admin/workers/status` | Already falls back to SQLite (`workers/status/route.ts:103-119`); add `source`/age metadata only (no contract break). |
| POST | `/api/admin/workers/engine` | Keep control behavior; return the same live state shape as GET; keep leader-gate messaging (`engine/route.ts:68-73`). |
| POST | `/api/admin/workers/trigger` | No contract change required for resilience; UI must show that a spawned task needs a running worker (`trigger/route.ts:16-52`). |
| PATCH | `/api/admin/workers` | No contract change; synchronous `runNow`/`retry` (`workers/route.ts:288-313`) must surface timeout/queued/error states in the UI. |

---

## 3. Database Schema

**N/A — no schema change.** Reason: this feature reuses existing Prisma models (`WorkerStatus`,
`WorkerTask`, `CronJob`) and the existing SQLite mirror tables (`worker_status`, `worker_task`,
`cron_job`; `lib/sqlite.ts:419,423,491-507`). No migration, no `prisma contract emit` needed.

---

## 4. Functions to Implement

> PROPOSED names only where a new module is needed; exact paths are implementation choices.

### A. Resilient admin fetch helper (`PROPOSED` `lib/hooks/useResilientAdminFetch.ts` or `lib/admin/resilientFetch.ts`)

#### `resilientAdminFetch<T>(url: string, opts: { schema?: ZodType<T>; timeoutMs?: number; retries?: number }): Promise<{ data: T | null; status: "ok" | "error" | "unavailable"; error?: string; latencyMs: number }>`
- `AbortController` timeout (PROPOSED default 10s), at most 1 retry for GET with small backoff.
- Parses JSON safely; optional Zod validation; on 401 returns `status:"unavailable"` with `authExpired: true`.
- Never throws into the component; keeps last-good data at the caller (stale-while-error).

### B. Panel state component (`PROPOSED` `app/components/admin/worker-console/ResilientPanel.tsx`)

#### `<ResilientPanel title state onRetry freshnessMs>{children}</ResilientPanel>`
- Renders `loading | ok | empty | error | unavailable | degraded | stale` independently.
- Shows "last known" timestamp and mirror/stale badge; retry button only for its own panel.

### C. Page wiring

#### `app/admin/utils/tasks/page.tsx` `fetchTasks()`
- Replace the single `Promise.all` (`:183-199`) with independent fetches: tasks panel and cron-jobs
  panel each own state/error/retry; a failure in one leaves the other rendered.

#### `app/admin/utils/workers/page.tsx` `fetchData()`, `checkEngineStatus()`
- Independent panels for tasks, workers, engine, logs, probe (`:146-156`, `:237-264`).
- Engine badge derives from live state; `Start/Stop` is a confirmed control, disabled while pending.

#### `app/admin/utils/cron/page.tsx` `fetchCronJobs()`, `fetchDaemonStatus()`
- Independent states for job list and daemon chip (`:81-105`); explicit `stopped/stale/unknown`
  instead of a red chip for every non-running case (`:257-273`).

### D. Aggregate status route (`PROPOSED`, optional)

#### `app/api/admin/worker-console/status/route.ts` `GET`
- Runs each source in `Promise.allSettled` with its own timeout; maps to the §7 envelope.
- Admin auth first; `runtime = "nodejs"`; structured logs with request id + per-source latency.

---

## 5. Files to Change

| File | Change Type | Description |
|------|-------------|-------------|
| `app/admin/utils/tasks/page.tsx` | Modified | Independent panels, error/empty/retry, freshness |
| `app/admin/utils/workers/page.tsx` | Modified | Independent panels, live engine state, confirmed controls |
| `app/admin/utils/cron/page.tsx` | Modified | Independent job list + daemon states |
| `app/api/admin/workers/engine/route.ts` | Modified | Auth before side effect; live state; PROPOSED read-only GET |
| `app/api/admin/workers/route.ts` | Modified | Mirror fallback / structured partial GET |
| `app/api/admin/cron/route.ts` | Modified | Mirror fallback with freshness |
| `app/api/admin/cron/daemon/route.ts` | Modified | Explicit state + source |
| `app/api/admin/workers/status/route.ts` | Modified | Source/age metadata only |
| `app/api/admin/worker-console/status/route.ts` | **Created** (PROPOSED) | Aggregate read-only endpoint |
| `app/components/admin/worker-console/ResilientPanel.tsx` | **Created** (PROPOSED) | Per-panel states |
| `lib/hooks/useResilientAdminFetch.ts` (path PROPOSED) | **Created** | Timeout/abort/retry/validation helper |
| `lib/__tests__/resilientAdminFetch.test.ts` | **Created** | Helper unit tests |
| `lib/__tests__/workerConsoleStatusRoute.test.ts` | **Created** | Aggregate route tests |
| `e2e/admin-worker-console.spec.ts` | **Created** | Chrome-only e2e |
| `docs/...`/`.agents/...` | Modified | Documentation per plan checklist |

Not touched: `lib/audit.ts`, `app/admin/layout.tsx`, Spec 50 files and decision-engine-tuning paths
(active streams). If a new audit tag is required, it is a deferred follow-up, not part of this lane.

---

## 6. Dependencies

### New Packages

| Package | Version | Reason |
|---------|---------|--------|
| None | — | `zod`, native `fetch`, `AbortController` already available |

### Internal Dependencies

| Module | Function Used | Purpose |
|--------|---------------|---------|
| `@/lib/auth` | `auth()` | Admin gate on every route |
| `@/lib/prisma` | `db8.orm.public.*` | Authoritative reads |
| `@/lib/sqlite` | `getSqliteFallback()`, `getWorkerStatuses()`, `getCronJobs()`, `getWorkerTasks()`, `isControlMirrorFresh()` | Mirror fallback with freshness (`lib/sqlite.ts:419-425,504-507`) |
| `@/lib/services/worker/worker-engine` | `startWorker`, `stopWorkerEngine` | Control actions |
| `@/lib/services/worker/cron-daemon` | `startCronDaemon`, `stopCronDaemon`, `getCronDaemonStatus`, `isDaemonHeartbeatFresh`, `DAEMON_ID` | Daemon state |
| `@/lib/services/leader` | `acquireLeaderLock`, `leaderWorkerId`, `LEADER_STALENESS_MS` | Leader state |
| `@/lib/services/degradedMode` | `evaluateDegradedMode` | Degraded indicator (read-only) |
| `@/lib/logger` | `logger.info/warn/error` | Structured logs |

---

## 7. API Contract

> PROPOSED only for new/added fields. Existing fields stay backward compatible; exact final shape is
> subject to approval (OPEN QUESTION 6).

### GET /api/admin/worker-console/status (NEW, PROPOSED)

**Auth:** admin session (`auth()` + `role === "admin"`), else 401 `{ error: "Unauthorized" }`.
**Runtime:** `nodejs`. **Never 500 because one source failed** (only auth/internal-unexpected errors).

```typescript
// Zod (PROPOSED)
const SourceStatus = z.enum(["ok", "degraded", "unavailable"]);
const SourceEnvelope = <T extends z.ZodTypeAny>(data: T) => z.object({
  status: SourceStatus,
  data: data.nullable(),           // null when unavailable
  error: z.string().nullable(),    // sanitized, no stack/HTML
  latencyMs: z.number().nonnegative(),
  observedAt: z.string().datetime(), // ISO
  source: z.enum(["prisma", "sqlite-mirror", "in-memory", "unknown"]),
});
const responseSchema = z.object({
  generatedAt: z.string().datetime(),
  requestId: z.string(),
  engine: SourceEnvelope(z.object({
    state: z.enum(["running", "idle", "standby", "not-started", "unknown"]),
    workerRunning: z.boolean(),
    cronDaemonRunning: z.boolean(),
  })),
  daemon: SourceEnvelope(z.object({
    state: z.enum(["live", "stale", "stopped", "unknown"]),
    registeredJobs: z.number().int().nonnegative(),
    daemonId: z.string(),
    lastHeartbeatAt: z.string().datetime().nullable(),
    lastHeartbeatAgeMs: z.number().nullable(),
  })),
  workers: SourceEnvelope(z.array(z.object({
    workerId: z.string(), workerName: z.string().nullable(), status: z.string(),
    lastHeartbeat: z.string().nullable(),
  }))),
  tasks: SourceEnvelope(z.object({
    tasks: z.array(z.record(z.string(), z.unknown())),
    total: z.number().int().nonnegative().optional(),
  })),
  cronJobs: SourceEnvelope(z.array(z.record(z.string(), z.unknown()))),
});
```

**Response (200):** one envelope per source; `status:"degraded"` when mirror/stale or in-memory only,
`"unavailable"` when a source timed out or errored. **Response (401):** `{ error: "Unauthorized" }`.

### GET /api/admin/workers/engine (MODIFIED, PROPOSED)

```typescript
// Response (200) PROPOSED
{
  state: "running" | "idle" | "standby" | "not-started" | "unknown",
  workerRunning: boolean,
  cronDaemonRunning: boolean,
  leader: { worker: boolean, cronDaemon: boolean } | null,
  source: "in-memory",
  observedAt: string
}
```
Keep `isRunning` only if deprecated fields are tolerated by existing clients
(`workers/page.tsx:146-156`) during a transition.

### GET /api/admin/cron (MODIFIED, PROPOSED metadata)

Existing array response must remain (the page does `setCronJobs(data)` at `cron/page.tsx:98`).
PROPOSED: either add response headers (`X-Data-Source`, `X-Mirror-Age-Ms`) or a new
`?envelope=1` mode; do not change the default array shape without updating all callers.

---

## 8. UI/UX Requirements

### Components

| Component | Location | Purpose |
|-----------|----------|---------|
| `ResilientPanel` | `app/components/admin/worker-console/` | Per-panel loading/error/empty/degraded/stale + retry + freshness |
| `StatusBadge` | same | `idle/standby/not-started/running/unknown`, `live/mirror/stale` |
| `ConfirmControl` | same | Two-step confirm for start/stop/trigger/runNow/retry/cancel/delete, disabled while pending |

### States (per panel)

- **Loading**: skeleton only inside its own panel.
- **Empty**: "No tasks in queue" / "No cron jobs configured" with CTA (existing copy).
- **Error**: "Could not load tasks" + Retry + last-known data if any.
- **Unavailable**: source down and no mirror → explicit "UNKNOWN / unavailable", not zeros.
- **Degraded/Stale**: mirror data with age ("mirror · 3m old") and a warning tone.
- **Idle/Standby**: neutral/informational, not red: "Worker idle", "Standby (another instance is leader)".
- **Data**: as today.

### Responsive
- Desktop 1440px full layout; tablet 768px stacked; mobile 375px single column, tables scroll
  horizontally. No horizontal page overflow at 375px.

---

## 9. Rules & Guardrails

- [ ] No Prisma in client components
- [ ] Admin auth on every route (including the aggregate and the engine GET before side effects)
- [ ] All external input (query params/body) validated via Zod
- [ ] Errors return sanitized safe messages; never expose stack traces, SQL, connection strings, or upstream HTML
- [ ] Logging via `@/lib/logger` only (no `console.log`; remove existing `console.error` in touched paths or route them through the logger)
- [ ] Panels independent; no page-wide `Promise.all` for unrelated sources
- [ ] Mirror data always labeled with source + age; never presented as live
- [ ] Idle/standby/not-started is not an error
- [ ] Control actions require confirmation, are disabled while submitting, and report success/failure inline
- [ ] No schema/package/env/production change
- [ ] No edits to active-stream files (`lib/audit.ts`, `app/admin/layout.tsx`, decision-engine-tuning paths, Spec 50)
- [ ] No test weakening

---

## 10. Expected Behavior

1. When `/api/admin/workers` returns 500 or the network rejects, the tasks page still renders the
   cron-jobs panel (when on the cron category) and shows an error + Retry for the tasks panel.
2. When `/api/admin/workers/status` fails, the workers page still shows the task table and engine badge.
3. When `/api/admin/cron` fails, the cron page shows an error panel with Retry; the daemon chip still
   renders from `/api/admin/cron/daemon`.
4. When Prisma is unavailable, status panels show mirror data (if fresh) or `UNKNOWN`, with source and age.
5. When the worker engine is idle or this instance is standby, the UI shows a neutral
   `idle`/`standby` state, not an error, and Start/Stop remain actionable per leader result.
6. `GET /api/admin/workers/engine` without a session returns 401 and starts nothing.
7. After `Stop services`, the engine badge reflects stopped/unknown state (no stale `true` flag).
8. "Run Now" cron creates a task; the UI states it will execute only when a worker is running.
9. A `runNow`/`retry` PATCH that times out shows an inline failure and the task remains visible.
10. On session expiry (401), the page shows a clear re-auth action; no blank page.
11. 375px layout has no horizontal overflow; panels keep their own states.
12. Polling backoff (`workers/page.tsx:115-144`) still works and never blanks last-known data.

---

## 11. Error Handling

| Scenario | Behavior | Log Level |
|----------|----------|-----------|
| Prisma unavailable (plan hold/outage) | Mirror fallback if fresh, else `unavailable`/`UNKNOWN`; page still renders | `warn` |
| Mirror empty or stale | Label `stale`/`unknown`; do not present zeros as truth | `warn` |
| Single admin API 500 | That panel shows error + Retry; other panels unaffected | `error` |
| Network reject/timeout | Abort after timeout; bounded retry (GET only); stale-while-error | `warn` |
| 401 session expired | Clear re-auth action (redirect or refresh per decision) | `info` |
| Leader not acquired | `standby` state; no error banner | `info` |
| Worker not started | `idle`/`not-started`; start control enabled | `info` |
| Control action fails/timeouts | Inline error; task list refreshed; no false success | `error` |
| Malformed API response | Zod parse failure → `error` panel; never crash the page | `warn` |

---

## 12. Test Strategy

### Unit Tests
- [ ] `resilientAdminFetch`: timeout aborts, retry only for GET, 401 surfaced, Zod failure → error, never throws
- [ ] Envelope mapper: each source `ok|degraded|unavailable`, sanitized errors, latency recorded
- [ ] Engine state derivation: running/idle/standby/not-started/unknown from injected signals
- [ ] Mirror freshness: fresh → `degraded` with age; stale/empty → `unavailable`

### Integration / Route Tests (Jest, mocked auth/prisma/sqlite)
- [ ] Aggregate GET without auth → 401; with admin → 200
- [ ] One source throws/timeout → 200 with that source `unavailable`, others `ok`
- [ ] `/api/admin/cron` DB error + fresh mirror → array + metadata; stale mirror → explicit empty/metadata
- [ ] `/api/admin/workers/engine` GET: no session → 401 and `startWorker` not called; stop then GET → not running
- [ ] Existing route contracts unchanged for default requests

### Component Tests
- [ ] Tasks page: workers fetch rejects → cron panel still renders; error + retry present
- [ ] Workers page: status fetch fails → tasks table renders; engine badge independent
- [ ] Cron page: cron fetch fails → daemon chip renders; error + retry
- [ ] Idle/standby rendered as neutral states; 401 shows re-auth action

### E2E Tests (`e2e/admin-worker-console.spec.ts`, Chrome-only per user scope)
- [ ] Admin login → each of the three pages loads independently
- [ ] Intercept one admin API with 500 → other panels remain; retry recovers
- [ ] No page-wide blank state; 0 console errors beyond the intercepted request
- [ ] 375px no horizontal overflow

---

## 13. Performance Considerations

- Aggregate endpoint: parallel `Promise.allSettled` with per-source timeout (PROPOSED 5s) and a total
  budget (< 10s); bounded `take`/`limit` reused from `workers/status/route.ts:95-101`.
- No N+1: reuse existing queries; no new per-row fetches.
- Polling: keep workers-page backoff; do not add aggressive polling to tasks/cron without a decision.
- Client: abort in-flight requests on unmount; do not re-render whole page for one panel state.

## 14. Security Considerations

- **Auth**: admin session on every route; fix the pre-auth side effect in `engine/route.ts:91-96`.
- **Input**: Zod for query params (`limit`, `includeOffline`, new envelope flags) and bodies.
- **Output**: sanitized errors only; no upstream HTML, stack, SQL, or connection details in the UI.
- **Secrets**: never in client components, logs, tests, docs, or `NEXT_PUBLIC_*`; never read `.env*`.
- **RBAC**: control actions admin-only; no privilege escalation via aggregate endpoint (read-only).
- **Audit**: existing audit facility for control actions where possible without touching `lib/audit.ts`;
  otherwise documented deferred.

## 15. Definition of Done

- [ ] Capability, spec and plan approved by a human
- [ ] Per-panel independent states implemented on all three pages (loading/empty/error/unavailable/degraded/idle/standby)
- [ ] No page-wide `Promise.all` for unrelated sources; each panel has its own retry
- [ ] Engine GET: auth before side effects; live state (not `autoStarted`); stop reflected in status
- [ ] Mirror fallback with source/age labels where Prisma is unavailable (cron, tasks, workers, daemon)
- [ ] Idle/standby/not-started rendered as valid states
- [ ] Control actions confirmed, disabled while pending, inline success/failure
- [ ] 401 session-expiry UX handled (no blank page)
- [ ] Aggregate endpoint (if approved) never 500s because one source failed
- [ ] Unit + route + component tests pass (`npm run test`); e2e Chrome-only passes (`npm run test:e2e`)
- [ ] `npx tsc --noEmit` no new errors; `npm run lint` 0 errors; `npm run quickbuild` succeeds
- [ ] Responsive 375/768/1440 verified; 0 console errors in touched pages
- [ ] No schema/package/env/production change; no active-stream files touched
- [ ] Documentation updated (AGENTS.md row, CHANGELOG, TODO, Primer, agent-memory, Lessons if applicable)

---

## Resolved product answers (2026-12-13)

User answers, recorded verbatim-in-meaning; unresolved items remain PROPOSED:

| # | Question | Answer / decision |
|---|----------|-------------------|
| 1 | Idle semantics | **Still open.** Render idle/standby/not-started as neutral states; no severity decision. |
| 2 | Engine GET side effect | **Resolved in code:** GET is read-only after auth; boot startup stays in `instrumentation.ts`; POST controls. |
| 3 | `isRunning` truth source | **Partially resolved:** live `isWorkerRunning()` + `getCronDaemonStatus()`; leader freshness not combined. |
| 4 | `Run Now` execution model | **Async.** Enqueue a worker task and return a queued task id; the worker drains it. UI states the task runs only when a worker is running. No synchronous `executeTask` in the HTTP request. |
| 5 | Mirror trust policy | **Baseline.** Reuse `isControlMirrorFresh` with the existing control TTL (5 min, PROPOSED); label mirror source + age; controls disabled while serving mirror-only data with a reason. |
| 6 | Aggregate endpoint | **Per-panel baseline (recommended path).** No `GET /api/admin/worker-console/status` in this phase. |
| 7 | Auth-expiry UX | **Redirect to login with "Login expired".** On 401, `router.push("/auth/signin")` and show a "Login expired" notice (inline/query param only if the signin page already supports it; do not invent a new param contract). |
| 8 | Polling policy | **Preserve the workers page's existing backoff.** No new polling on tasks/cron. |
| 9 | Badge vocabulary | **Use the literal kinds** (`idle`, `standby`, `not-started`, `running`, `unknown`, `live`, `mirror`, `stale`) until product copy is decided. |
