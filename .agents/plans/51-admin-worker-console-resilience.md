# Implementation Plan — Admin Worker Console Resilience

> **STATUS: DRAFT · PROPOSED · PENDING APPROVAL** (no implementation; no code changed).
> Generated from spec: `.agents/specs/51-admin-worker-console-resilience.md`
> Capability: `.agents/specs/51-admin-worker-console-resilience-capability.md` (DRAFT,
> `needs product clarification first`)
> Branch (proposed): `feature/admin-worker-console-resilience`
> Created: 2026-12-12
>
> **APPROVAL GATE**: no step below may be executed until (a) the capability OPEN QUESTIONS are
> answered by the product owner, and (b) the capability, spec and this plan are human-approved.
> No nested subagents; no auto git; no package/schema/env/prod changes.

---

## Approaches Considered (A–J)

| # | Approach | Pros | Cons | Recommendation |
|---|----------|------|------|----------------|
| **A** | Independent per-panel fetches with local error/empty/loading + per-panel retry instead of page-wide `Promise.all` | Eliminates the confirmed root failure (`tasks/page.tsx:183-199`, `workers/page.tsx:241-244`); smallest, most direct change; no new API | More components/state; repeated boilerplate unless a helper exists | **Adopt (core)** |
| **B** | Read-only aggregated status endpoint returning partial results with per-source `ok\|error\|unavailable` | One round-trip; server-side fallback/timeout; consistent envelope; easy freshness metadata | New API surface + tests; risk of duplicating existing routes; overkill for three pages unless consolidation is a goal | **Adopt as optional Phase 2**, only if OPEN QUESTION 6 says yes |
| **C** | Shared resilient client fetch helper (timeout, abort, bounded retry/backoff, stale-while-error, Zod validation) | Kills silent failures and hung requests; one tested place for policy; works with A | Must avoid retry storms on mutations; needs careful timeout defaults | **Adopt (core companion to A)** |
| **D** | Separate read-only status from control actions (start/stop/trigger/run) with confirmation, disabled states, idempotency | Prevents accidental double actions and false "running" toggles (`workers/page.tsx:177-195`); clearer UX | Larger UI diff; idempotency for `runNow` is inherently non-idempotent (task execution) | **Adopt for confirm/disable/inline result; true idempotency deferred** |
| **E** | SQLite-first/mirror fallback for worker/cron status when Prisma is unavailable + explicit `DEGRADED`/`UNKNOWN` | Reuses existing mirror (`lib/sqlite.ts:419-425,504-507`) and precedent (`workers/status/route.ts:103-119`); no schema change | Mirror is per-instance and may be stale/empty; must never be shown as authoritative | **Adopt with mandatory freshness labels; only where mirror exists** |
| **F** | Worker idle/not-started/leader-not-acquired as valid states (`idle`, `standby`, `not-started`) | Matches leader semantics (`leader.ts:105-155`); stops false alarms; clarifies engine flag lie | Requires product label decisions (OPEN QUESTION 1/9) | **Adopt (semantics), labels pending** |
| **G** | Cross-page navigation resilience: each page loads independently, no shared global state | Already true structurally (`layout.tsx:6-31` only nav); invariant to preserve | Mostly a non-change/guardrail | **Adopt as invariant + e2e guard** |
| **H** | Observability: request ids, structured logger, audit for control actions, per-source latency | Diagnosable failures; supports B; audit trail | `lib/audit.ts` is off-limits (active stream) → audit tags deferred; logger only now | **Adopt request-id/latency logging; audit deferred** |
| **I** | Auth/session expiry handling (401 redirect/refresh, no blank page) | Removes dead-end "Access Denied" / silent empty states | UX decision needed (OPEN QUESTION 7) | **Adopt after decision; minimal now: explicit re-auth action** |
| **J** | Partial-data UI with freshness/staleness indicator and "last known" timestamps | Makes mirror/stale honest; operator trust | Needs consistent age formatting | **Adopt** |

**Recommendation (phased, smallest complete change first):**
1. **Phase 1 (client resilience, no API surface change):** A + C + F + J + I-lite, with G kept as an
   invariant and D applied to existing controls (confirm/disable/inline result). This alone fixes the
   user-visible "everything fails together" concern.
2. **Phase 2 (server partial results):** E for the routes that already have mirror access, plus B
   only if approved. Fix the engine GET truth/ordering (`engine/route.ts:91-101`) here.
3. **Phase 3 (observability):** H logger/request-id/latency; audit tags deferred to the stream that
   owns `lib/audit.ts`.

No invented product truth: states/labels/polling/`runNow` model are in the spec OPEN QUESTIONS.

---

## Fault Matrix

| Fault | Current likely failure (evidence) | Desired independent behavior | Verification |
|-------|-----------------------------------|------------------------------|--------------|
| Worker engine not started | Engine GET reports `autoStarted` flag; queue not drained; Start button state may be wrong (`engine/route.ts:40,101`, `workers/page.tsx:177-195`) | Engine badge `idle`/`not-started`; Start control available; tasks page still usable; spawned tasks visibly "waiting for worker" | Unit: state derivation; component: idle renders neutral; e2e: start control works |
| Leader not acquired (standby instance) | `autoStarted=true` even with no lock; misleading "running" | Badge `standby` with reason; no error banner; controls reflect leader result | Route test mocking `acquireLeaderLock` false; component test |
| Prisma DB unavailable | `/api/admin/workers` 500 (`workers/route.ts:127-130`); `/api/admin/cron` 500 (`cron/route.ts:48-51`); pages silently empty (`tasks/page.tsx:200-202`, `cron/page.tsx:100-105`) | Mirror data labeled `mirror · age` or `UNKNOWN`; page renders; Retry; polls back off | Route test (db-unavailable + fresh/stale mirror); component test |
| One fetch network-rejects | `Promise.all` rejects → both panels skipped (`tasks/page.tsx:183-199`, `workers/page.tsx:241-244`) | Only that panel errors; others render; per-panel retry | Component test with one rejected fetch |
| Session expired (401) | Static "Access Denied" block / silent empty list (`tasks/page.tsx:407-416` etc.) | Clear re-auth action; no blank page; data panels not stuck loading | Component test 401 |
| Cron daemon stopped | Cron page red "Stopped" chip for every non-running case (`cron/page.tsx:257-273`) | `stopped` vs `stale` vs `unknown` vs `standby` distinct; jobs list unaffected | Component test; route test daemon states |
| Daemon status DB read fails | Daemon route tolerates via `.catch(() => null)` (`cron/daemon/route.ts:35-46`) | Same tolerance + explicit `source`/`unknown` | Route test |
| "Run Now" cron while worker idle | Task is created but never executes; UI says "View it in Tasks" (`cron/page.tsx:157-176`, `trigger/route.ts:16-52`) | UI states execution requires a running worker; task visible as pending | Component test; e2e intercepted |
| `runNow`/`retry` exceeds Netlify timeout | Synchronous `executeTask` in request (`workers/route.ts:288-313`); browser sees 502 | Inline failure/timeout message; task state refreshed; no false success | Route test timeout mock; component test |
| Logs API fails | Logs tab spinner ends silently (`workers/page.tsx:197-222`) | Logs panel error + retry; other tabs unaffected | Component test |
| Aggregate source times out (Phase 2) | n/a (new) | 200 with that source `unavailable`, others `ok` | Route test |

---

## Implementation Steps

> Ordered, atomic, each independently verifiable. Files/functions are exact where known.
> `[GATED]` steps require product answers; `[OPT]` steps require approval of the optional endpoint.

### Phase 0: Approval and baseline

1. **Resolve OPEN QUESTIONS 1–4, 6–7, 9** in the capability/spec → verify: answers recorded in
   `.agents/sessions/2026-12-12-<hash>/decisions.md`; capability `HANDOFF` updated from
   `needs product clarification first`.
2. **Baseline the current behavior** (read-only): run targeted tests that exist for these routes →
   verify: `npm run test -- admin/workers` (or equivalent existing suites) passes before changes;
   record exact command/output in `flow.md`.

### Phase 1: Client resilience (A + C + F + J + I-lite)

3. **Create the resilient fetch helper** `lib/hooks/useResilientAdminFetch.ts` (path PROPOSED) with
   `resilientAdminFetch<T>(url, { schema?, timeoutMs?, retries? })` → verify: new unit tests
   `lib/__tests__/resilientAdminFetch.test.ts` cover timeout abort, GET-only retry, 401 flag, Zod
   failure, never throws.
4. **Create `ResilientPanel` + `StatusBadge`** under `app/components/admin/worker-console/` →
   verify: component tests for loading/empty/error/unavailable/degraded/stale/idle/standby states;
   `npx tsc --noEmit` no new errors.
5. **Rewire `app/admin/utils/tasks/page.tsx` `fetchTasks()`** (`:179-205`) into independent tasks and
   cron-jobs panels with per-panel error/retry/freshness; keep deep-link fetch (`:214-233`) isolated →
   verify: component test "workers fetch rejects → cron panel still renders + retry"; existing
   behavior (filters, detail drawer, create) unchanged.
6. **Rewire `app/admin/utils/workers/page.tsx`** `fetchData()` (`:237-264`) and
   `checkEngineStatus()` (`:146-156`) into independent panels; keep self-scheduling backoff
   (`:115-144`) but never blank last-known data; add inline control results for
   `handleRunNow`/`handleRetry`/`handleCancel`/`handleDelete` (`:295-379`) with disabled-while-pending →
   verify: component tests for independent failure + idle/standby badges; poll backoff test still green.
7. **Rewire `app/admin/utils/cron/page.tsx`** `fetchCronJobs()`/`fetchDaemonStatus()` (`:81-105`) into
   independent states; replace the binary red/green daemon chip (`:257-273`) with
   `live|stale|stopped|unknown`; keep the 60s refresh (`:213-217`) → verify: component tests for cron
   failure + daemon healthy and vice versa.
8. **Session-expiry UX (I-lite)** in the three pages: on `authStatus === "unauthenticated"` or API 401,
   render an explicit sign-in action instead of a dead block → verify: component test; e2e with an
   expired/mocked session redirects or shows the action (per answer to OPEN QUESTION 7).

### Phase 2: Server truth and partial results (F + E + engine fix) [GATED]

9. **Fix `app/api/admin/workers/engine/route.ts`**: move the session check before any side effect
   (`:91-96`); derive a live state instead of `autoStarted` (`:9,40,101`); reset state on `stop`
   (`:74-79`); keep leader-gate messages → verify: route tests "no session → 401 and start not
   called", "stop then GET → not running", "standby → state standby"; `workers/page.tsx` consumes
   the new shape (backward-compatible transition field if needed).
10. **[GATED]** **Mirror fallback for `GET /api/admin/cron`** (`cron/route.ts:41-51`) using
    `getSqliteFallback()?.getCronJobs()` gated by `isControlMirrorFresh("cron_job", maxAgeMs)`
    (`lib/sqlite.ts:419,504-507`) with `source`/`ageMs` metadata that preserves the default array
    response (headers or `?envelope=1`; see spec §7) → verify: route test db-unavailable + fresh
    mirror → 200 with data+metadata; stale/empty → explicit empty + metadata, never fake zeros.
11. **[GATED]** **Mirror fallback / structured partial for `GET /api/admin/workers`**
    (`workers/route.ts:76-131`) using `getWorkerTasks()`/`getCronJobs()` with freshness → verify:
    route test; page renders degraded badge.
12. **[GATED]** **Daemon/status metadata**: add `state`/`source` to `cron/daemon/route.ts:47-60` and
    `workers/status/route.ts:103-119` without breaking existing fields → verify: route tests.

### Phase 3: Optional aggregate endpoint (B) [OPT]

13. **[OPT]** **Create `app/api/admin/worker-console/status/route.ts`** `GET` with the Zod envelope
    from spec §7, admin auth, `runtime = "nodejs"`, per-source timeout via `Promise.allSettled`,
    request id, per-source latency → verify: route tests (401; all ok; one source throws; one source
    times out → always 200 partial); `npx tsc --noEmit`; no secrets in errors.
14. **[OPT]** **Wire pages to the aggregate only if it replaces (not duplicates) per-panel fetches** →
    verify: same component tests as Phase 1 still pass.

### Phase 4: Verification

15. **Targeted tests** → verify: `npm run test -- workerConsole resilientAdminFetch admin` (exact
    paths finalized during implementation) all green.
16. **Full gates** → verify: `npx tsc --noEmit` (no new errors) · `npm run test` · `npm run lint`
    (0 errors) · `npm run quickbuild`.
17. **E2E (Chrome-only)** `e2e/admin-worker-console.spec.ts`: admin login, three pages load, intercept
    one API with 500 → other panels remain + retry recovers, 375px no overflow, 0 unexpected console
    errors → verify: `npm run test:e2e -- --project=chromium e2e/admin-worker-console.spec.ts`.
18. **Manual UI check** on `:3000` with admin credentials: three pages, dark/light, 375/768/1440,
    no console errors → verify: screenshots/notes in session folder. Never assert live NSE values.

### Phase 5: Documentation

19. Update `AGENTS.md` version row, `.agents/CHANGELOG.md` + `.agents/changelog/versions-v3.XX.md`,
    `TODO.md`, `Primer.md`, `agent-memory.md`, `Lessons.md` (if a pattern emerged),
    `.agents/session-todos.md`, `.agents/handoffs/active/latest.md`, session `decisions.md`/`flow.md`
    → verify: files updated, no duplicate docs, doc-size guard passes if present.

---

## Test Strategy

### Unit (Jest)
| Test | File | Verifies |
|------|------|----------|
| Timeout aborts request | `resilientAdminFetch.test.ts` | AbortController |
| Retry only GET, bounded | `resilientAdminFetch.test.ts` | No mutation retry storms |
| 401 flagged, never throws | `resilientAdminFetch.test.ts` | Session expiry path |
| Zod mismatch → error state | `resilientAdminFetch.test.ts` | Malformed API safety |
| Engine state derivation (running/idle/standby/not-started/unknown) | `workerEngineState.test.ts` (PROPOSED) | F truth |
| Envelope mapping ok/degraded/unavailable + sanitized error | `workerConsoleStatusRoute.test.ts` | B/E |

### Route/Integration (Jest, mocked auth/prisma/sqlite)
| Test | Verifies |
|------|----------|
| Aggregate GET 401 without admin; 200 with admin | Auth |
| One source throws/timeouts → 200 partial | B invariant |
| `/api/admin/cron` DB error + fresh mirror → data + metadata | E |
| Stale/empty mirror → explicit unknown, no fake zeros | E honesty |
| Engine GET: 401 starts nothing; stop reflected; standby | F fix |
| Existing default contracts unchanged | Backward compatibility |

### Component (Testing Library)
| Test | Verifies |
|------|----------|
| Tasks page: one fetch rejects → other panel renders + retry | A |
| Workers page: status fails → tasks + engine independent | A |
| Cron page: cron fails → daemon chip independent | A |
| idle/standby neutral; 401 re-auth action | F/I |

### E2E (Playwright, Chrome-only per user scope)
| Test | Verifies |
|------|----------|
| Admin login → each page loads independently | G |
| Intercept one admin API 500 → other panels remain, retry recovers | A/C |
| 375px no horizontal overflow; no page-wide blank | Responsive |
| Dark mode renders (optional if cheap) | UI |

---

## Risks & Tradeoffs

| Risk | Mitigation | Deferred |
|------|------------|----------|
| Mirror data is stale/wrong and misleads operators | Mandatory `source`+`age`+`stale` badge; `isControlMirrorFresh` gate; reads only | False-positive policy for controls |
| Retry/backoff amplifies load during an outage | Bounded retries (GET only), exponential backoff, abort timeouts; keep worker backoff | Circuit-breaker tuning |
| Aggregate endpoint duplicates existing routes | Only approved if it replaces fetches; otherwise skip Phase 3 | Consolidation decision |
| Engine behavior change (auto-start removal) breaks expectations | Keep POST/`instrumentation.ts` auto-start; GET read-only behind a decision; transition field | Full control-plane redesign |
| Synchronous `runNow` still times out on Netlify | Surface failure/queued state now; async `runNow` is Spec 42 scope | Async execution |
| `lib/audit.ts` not editable (active stream) | Reuse existing audit facility; document deferred tags | New audit tags |
| Merge conflict with Spec 50 stream | Touch only the three pages + their routes/new files; never `app/admin/layout.tsx`, tuning paths | — |
| E2E flakiness on single-threaded dev server | Intercept/mocked APIs, serial spec, Chrome-only, `waitForURL`/`noWaitAfter` patterns | Cross-browser |
| Test weakening temptation | New tests must be added, existing kept; review diff for skipped/removed assertions | — |

---

## Documentation Checklist

- [ ] **AGENTS.md** — compact version row (respect the file-size guard; if at cap, record in changelog detail per Lesson 142)
- [ ] **CHANGELOG** — `.agents/changelog/versions-v3.XX.md` detail + index
- [ ] **TODO.md** — quick-reference row
- [ ] **Primer.md** — current status
- [ ] **agent-memory.md** — activity entry
- [ ] **Lessons.md** — only if a new pattern/bug is discovered
- [ ] **Session memory** — `.agents/sessions/2026-12-12-<hash>/decisions.md` + `flow.md`
- [ ] **session-todos.md** / **handoffs/active/latest.md** updated
- [ ] No duplicate docs; canonical `.agents/skills` only; no `.opencode/skills`

---

## Pre-Commit Gate

1. Approval recorded for capability + spec + plan and OPEN QUESTIONS resolved.
2. `npx tsc --noEmit` no new errors · `npm run test` all pass · `npm run lint` 0 errors ·
   `npm run quickbuild` succeeds.
3. E2E Chrome-only spec passes; manual UI check done (375/768/1440, dark/light, 0 console errors).
4. `git status` reviewed: no junk artifacts, no secrets, no `.env*`, no active-stream files touched.
5. Documentation checklist complete; engineering checklist (`.agents/rules/checklist.md`) validated.
6. No auto commit/push/PR/deploy; merge/deploy remain user-controlled.
