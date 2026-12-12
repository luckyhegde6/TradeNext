# Capability Plan (SRS) — Admin Worker Console Resilience

> **STATUS: DRAFT · PROPOSED · PENDING APPROVAL** (no implementation, no code, no production claims).
> Produced by `architect`/`product-capability` from a read-only source inspection on 2026-12-12.
> Evidence is `file:line` from the working tree only; **nothing here was verified against production**.
> Save path: `.agents/specs/51-admin-worker-console-resilience-capability.md` (NN 51 confirmed unused).
> **Do not invent product truth.** Open product decisions are in `OPEN QUESTIONS`.

## CAPABILITY

The operator is an authenticated admin who uses the three interlinked console pages
`/admin/utils/tasks`, `/admin/utils/workers`, `/admin/utils/cron`. Today each page loads several
admin APIs in one client-side batch and silently degrades to an empty list (or a page-wide failure)
when one subsystem is down, when the worker engine has not started, or when the leader lock was not
acquired. After this capability ships, each page and each panel has an explicit, independent state
(`ok | empty | error | unavailable | degraded | stale`) with its own retry, worker idle/standby/
not-started is a valid first-class state rather than an error, control actions are clearly separated
from read-only status with confirmation and disabled states, and a DB outage falls back to the
existing SQLite mirror or an explicit `UNKNOWN` instead of a blank page. The outcome: one failing
subsystem can no longer blank or mislead another panel, and the operator can always tell what is
live, stale, unavailable, or simply idle.

## CONSTRAINTS

Fixed rules, invariants and boundaries (from source inspection):

- **Independence invariant.** The three pages share only navigation (`app/admin/utils/layout.tsx:6-31`)
  and cross-links (`app/admin/utils/tasks/page.tsx:424-429`, `workers/page.tsx:418-424`,
  `cron/page.tsx:241-247`). No page may require another page's API to have succeeded.
- **One failed fetch must not fail a whole page.** Current anti-patterns:
  `tasks/page.tsx:183-199` and `workers/page.tsx:241-244` batch fetches with `Promise.all`;
  `tasks/page.tsx:200-202`, `workers/page.tsx:258-260`, `cron/page.tsx:81-90,92-105` only
  `console.error` on failure, so HTTP errors render as an empty/zero state with no message.
- **Engine status must be live state, not a flag.** `autoStarted` is module-local
  (`app/api/admin/workers/engine/route.ts:9`), set true even when neither leader lock was acquired
  (`:40`), returned as `isRunning` (`:101`), and never reset by `stop` (`:74-79`).
- **No side effect before auth.** The engine `GET` calls `autoStartEngine()` before the session
  check (`engine/route.ts:91` vs `:93`); the capability must not let an unauthenticated request
  start services or acquire leader locks.
- **Idle is valid.** Worker engine idle, daemon stopped, or leader-not-acquired can be a normal
  state (standby instance); it must be labeled, not treated as an error
  (leader semantics: `lib/services/leader.ts:38,105-155`).
- **SQLite fallback is local and possibly stale.** The mirror exists for `worker_status`,
  `worker_task`, `cron_job` (`lib/sqlite.ts:419,423,491-507`) and has a freshness gate
  `isControlMirrorFresh(table, maxAgeMs)` (`lib/sqlite.ts:504-507`). Mirror data must never be
  presented as authoritative without a `stale`/`mirror` marker and a `last known` timestamp.
- **Existing fallback precedent.** `app/api/admin/workers/status/route.ts:103-119` already serves the
  SQLite `worker_status` mirror on DB-unavailable errors; that pattern may be reused, not duplicated.
- **Control actions stay explicit.** `Run Now`/`Retry`/`Run Now` cron create tasks
  (`app/api/admin/workers/trigger/route.ts:16-52`) that only execute if a worker is running;
  `PATCH runNow` executes synchronously inside the request
  (`app/api/admin/workers/route.ts:288-313`, `executeTask` awaited) and can hit the Netlify gateway
  timeout. Any change to this behavior is a product decision (OPEN QUESTION).
- **Auth contract.** Every admin API checks `auth()` + `session.user.role === "admin"`
  (e.g. `workers/route.ts:78-81`, `workers/status/route.ts:88-91`, `cron/route.ts:32-35`).
  Pages render a static "Access Denied" block on unauthenticated session
  (`tasks/page.tsx:407-416`, `workers/page.tsx:404-413`, `cron/page.tsx:227-236`).
- **No schema/package/env/production change.** Reuse existing dependencies (`zod`, native `fetch`,
  `AbortController`); no new package, no Prisma contract change, no `.env*`, no production data.
- **Do not touch active-stream files.** `app/api/admin/decision-engine-tuning/**`,
  `app/admin/decision-engine-tuning/**`, `app/components/decision-engine-tuning/**`,
  `app/admin/layout.tsx`, `lib/audit.ts`, `lib/services/decision-engine-tuning/**`,
  `e2e/decision-engine-tuning.spec.ts`, `docs/decision-engine-tuning-explainer.html`,
  or Spec 50 files. New control-action audit tags in `lib/audit.ts` are therefore **deferred**;
  reuse existing audit facilities or note as follow-up.
- **No test weakening.** Existing admin route/component tests must keep passing; new behavior needs
  new tests (unit/component/e2e Chrome-only).

## IMPLEMENTATION CONTRACT

### Actors
- Admin operator (authenticated, role `admin`).
- In-process worker engine (`lib/services/worker/worker-engine.ts`).
- In-process cron daemon (`lib/services/worker/cron-daemon.ts`).
- Leader election (`lib/services/leader.ts`).
- Prisma/PostgreSQL (authoritative) and the local SQLite mirror (`lib/sqlite.ts`).

### Surfaces
- Pages (modified): `app/admin/utils/tasks/page.tsx`, `app/admin/utils/workers/page.tsx`,
  `app/admin/utils/cron/page.tsx`.
- Shared UI/helper (new, proposed): `app/components/admin/worker-console/` (panel wrapper with
  state/retry/freshness) and `lib/hooks/useResilientAdminFetch.ts` (or equivalent; exact path is an
  implementation choice, not product truth).
- Existing APIs (modified behavior only where stated): the seven routes listed in spec §2.
- Proposed new read-only aggregate API: `GET /api/admin/worker-console/status` (spec §7 shape).
  PROPOSED, optional Phase 2; the per-panel approach must work without it.

### States and transitions
- Per panel: `loading → ok | empty | error | unavailable | degraded | stale`; user retry from any
  terminal state; background poll may move `ok → stale` on failure, never `ok → blank`.
- Engine: `running | idle | standby | not-started | unknown` (PROPOSED; exact labels OPEN QUESTION).
- Daemon: `live | stale | stopped | unknown`.
- Data provenance: `live(prisma) | mirror(sqlite, ageMs) | unknown`.
- Control action: `idle → confirming → submitting → succeeded | failed(message)`, button disabled
  while submitting.

### Interfaces / inputs / outputs
- Aggregate endpoint (PROPOSED, justified because the user explicitly wants partial results with
  per-source status): Zod-validated response, admin auth, `runtime = "nodejs"`, per-source envelope
  `{ status: "ok" | "degraded" | "unavailable", data: T | null, error: string | null, latencyMs:
  number, observedAt: string, source: "prisma" | "sqlite-mirror" | "in-memory" | "unknown" }`.
  Exact shape in spec §7; it must never 500 because one source failed.
- Client helper contract: timeout via `AbortController`, one bounded retry for idempotent GETs,
  stale-while-error (keep last good data), optional Zod parse of the response, 401 → session-expiry
  handler.
- Existing routes: unchanged request contracts; `engine GET` behavior (auto-start) is an OPEN
  QUESTION with a recommendation to make it read-only.

### Data model implications
None. No Prisma model or contract change. Reuse `WorkerStatus`, `WorkerTask`, `CronJob` and the
SQLite mirror tables (`worker_status`, `worker_task`, `cron_job`).

### Security / policy constraints
- Admin-only on every route, including the proposed aggregate.
- No unauthenticated side effects (engine GET ordering).
- Error messages returned to the UI are sanitized (`error: "unavailable"` + optional safe code), never
  stack traces, connection strings, or upstream HTML (existing 404 HTML dump precedent in the admin
  AI monitoring page was previously fixed; do not regress).
- No secrets/PII in logs, UI, tests, or docs; never read `.env*`.

### Observability / operator requirements
- Structured `@/lib/logger` logs with a per-request id and per-source latency/status.
- Existing audit mechanism for control actions (start/stop/trigger/runNow/retry/cancel/delete) where
  achievable without editing `lib/audit.ts`; otherwise documented as a deferred follow-up.
- Freshness shown in UI (`observedAt`, "last known", mirror age).
- No production claims; local verification only.

## NON-GOALS

- Redesigning durable Netlify worker/cron execution (Spec 42 chain: fencing, chunking, async `runNow`).
- Changing leader election, reaping, task timeout, or degraded-mode policy
  (`lib/services/leader.ts`, `lib/services/degradedMode.ts` behavior is reused, not redesigned).
- Schema, package, env, or production changes of any kind.
- Merging the three pages into one console (navigation may stay as-is).
- Fixing unrelated pre-existing defects (e.g. synchronous `runNow` execution beyond surfacing it).
- Test weakening or deleting existing coverage.
- Production verification or deployment.

## OPEN QUESTIONS

1. **Idle semantics (product).** Is a stopped engine/daemon an expected production state (e.g.
   scheduled-off hours) or always an incident? Determines default badge severity and whether the
   page warns. `needs product clarification`.
2. **Engine GET side effect.** Should `GET /api/admin/workers/engine` remain an auto-start trigger,
   or become read-only with an explicit `Start services` control? Recommendation: read-only;
   auto-start stays in `instrumentation.ts`/POST. Changing it is behavior change.
3. **`isRunning` truth source.** Which signals define "running": local engine handle
   (`workerInterval != null`), daemon `running`, leader row freshness, or a combination? The current
   `autoStarted` flag is not acceptable (evidence above).
4. **`Run Now` execution model.** Keep synchronous `executeTask` in the HTTP request (risk: Netlify
   timeout, `workers/route.ts:288-313`) or enqueue-only and let the worker drain (requires worker
   running)? Recommendation: at minimum surface timeout/queued state; full async is Spec 42 scope.
5. **Mirror trust policy.** Max age before the SQLite mirror must be labeled `stale` (reuse
   `isControlMirrorFresh` with which `maxAgeMs`?), and may control actions ever be allowed while
   degraded? Recommendation: reads only; controls disabled with a reason.
6. **Aggregate endpoint.** Do we need `GET /api/admin/worker-console/status`, or are independent
   per-panel fetches enough? (Architecture preference; the per-panel approach is the baseline.)
7. **Auth-expiry UX.** Redirect to `/login?next=…`, inline re-auth, or NextAuth session refresh?
8. **Polling policy.** Should tasks/cron poll like workers, or stay manual-refresh? Existing workers
   poll has backoff (`workers/page.tsx:115-144`); no polling on tasks/cron.
9. **Badge vocabulary.** Exact user-facing labels for `standby`, `not-started`, `idle`, `degraded`,
   `unknown` (product copy).

## HANDOFF

- **`needs product clarification first`** — questions 1–4, 6–7 above gate implementation details;
  the technical baseline (independent panels, resilient fetch helper, valid idle states, mirror
  fallback with markers, control/status separation) can proceed after answers.
- Next TradeNext lane: `spec-driven-development` → `writing-plans` → implement → verify →
  `docs-workflow` / `docs-updater`, after human approval of this capability plan and
  `.agents/specs/51-admin-worker-console-resilience.md` +
  `.agents/plans/51-admin-worker-console-resilience.md`.
- No nested subagents; no `experimental.subagent_depth`; no auto git; no package/schema/env/prod.
