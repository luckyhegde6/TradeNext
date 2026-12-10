# Spec Document — Google Sheets Publication Reconciliation (Issue #138)

> **STATUS: DRAFT — human approval required before implementation.**
> Feature number 49. Branch: `feature/issue-138-sheets-reconciliation`.
> Capability plan (SRS): `.agents/specs/49-google-sheets-reconciliation-capability.md`.

## 1. Overview

**What**: Add a ledger-derived, admin-visible publication summary for Google Sheets exports — per run and per tab: expected/written/failed row counts, first/last timestamps, last success/failure, and a sanitized error category — plus a per-tab Retry action that reuses the existing sync drain. Read-only over `google_sheets_ledger`; no schema change and no change to producers or encoders.

**Why**: GitHub issue #138 (P0). Four read-only investigation streams confirmed: no run-level summary exists; `runId` is per-producer provenance only; http-append success is recorded as `delivered` without read-back; admin UI has a single global "Last sync" and no per-tab retry or last-success/failure surface. Spec 27 §16 documents a task that completed while nothing reached the sheet — the exact failure class this makes visible.

**Scope**: IN — read-only SQLite aggregation, pure summarizer, additive `/status` payload, new read-only seq-level drill-down route, admin UI columns/panel/per-tab Retry/Inspect, tests, OpenAPI mirror, docs. OUT — schema/migration, producers/encoders/tab registry, feature flag, export retry/backoff, read-back verification (deferred per capability OPEN QUESTION 1), stable event/signal IDs, `row_json` payload exposure, production deploy/merge.

**Capability plan (SRS)**: `.agents/specs/49-google-sheets-reconciliation-capability.md`. Must be human-approved before this spec. Open questions 1–2 require a product decision; this draft takes the documented defaults.

**Depends on**: Specs 19 (tracking), 20 (admin console), 26 (header labels), 27 (async rescan), 31 (env arming), 41 (sheets publish). Existing `google_sheets_ledger` in `lib/sqlite.ts:2082-2092`.

---

## 2. Routes

### New Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin/google-sheets/publication` | admin | Seq-level drill-down for one run/tab. Query: `runId` (required), `tab` (optional `TrackerTab`), `limit` (optional int, default 100, max 200). Response: `{ success, rows: LedgerDrillRow[], truncated }`. 400 on invalid/missing params; 401 non-admin. |

### Modified Routes

| Method | Path | Change |
|--------|------|--------|
| GET | `/api/admin/google-sheets/status` | Additive `publication` block: `{ tabs: TabPublication[], runs: RunPublication[], source: "ledger", truncated: boolean }`. Existing `success`, `status`, `sync` keys unchanged. |
| POST | `/api/admin/google-sheets/sync` | **No code change.** Existing `{tabs?: string[]}` body is used by the new per-tab Retry button. |
| GET | `/api/openapi` | Document the additive `publication` response schema for `/status`. |

All admin routes keep `runtime = "nodejs"`, `auth()` role gate → 401 for non-admin (`status/route.ts:24-27`).

---

## 3. Database Schema

**N/A — no schema change.** Justification: the capability plan forbids schema/migration/production changes without explicit permission, and `google_sheets_ledger` already carries every field needed (`seq`, `tab`, `row_json`, `run_id`, `reason`, `delivered`, `created_at`, `updated_at`; `lib/sqlite.ts:2082-2092`). No `prisma/contract.prisma` edit, no `prisma contract emit`, no migration, no `db verify` against a changed contract.

Migration notes: none. `prisma/generated` is untouched.

---

## 4. Functions to Implement

### A. `lib/sqlite.ts` — read-only aggregation

#### `getGoogleSheetsLedgerSummaries(limit: number): LedgerSummaryRow[]`

- SQL over `google_sheets_ledger`, grouped by `COALESCE(run_id, '(manual)')` + `tab`.
- Columns: `runId`, `tab`, `expected = COUNT(*)`, `written = SUM(delivered)`, `failed = COUNT(*) - SUM(delivered)`, `firstAt = MIN(created_at)`, `lastAt = MAX(updated_at)`, `lastSuccessAt = MAX(CASE WHEN delivered = 1 THEN updated_at END)`, `lastFailureAt = MAX(CASE WHEN delivered = 0 THEN updated_at END)`, `lastFailedReason` (reason from the newest `delivered = 0` row).
- Ordered by `lastAt DESC`, capped by `limit` (default in caller: 50). Never scans the whole table into JS.
- Read-only; no writes; returns `[]` on empty table or degraded/unavailable DB (with `logger.warn`).

### B. `lib/services/googleSheets/reconciliationService.ts` (new)

#### `sanitizeAppendError(reason: string): string`

- Maps raw failure reason to the code set already used for header diagnostics in `lib/services/googleSheets/tabs.ts:138-170`: `auth_failed`, `rate_limited`, `append_failed`, `no_spreadsheet`, `unknown_error`.
- Never returns provider text, tokens, URLs or ids. `unknown` input → `unknown_error`.

#### `summarizePublication(rows: LedgerSummaryRow[]): PublicationSummary`

- Pure, deterministic. Returns `{ tabs: TabPublication[], runs: RunPublication[], source: "ledger", truncated: boolean }`.
- `TabPublication`: `{ tab, expected, written, failed, lastSuccessAt, lastFailureAt, errorCategory }` aggregated across all grouped rows for the tab.
- `RunPublication`: `{ runId, tab, expected, written, failed, firstAt, lastAt, lastSuccessAt, lastFailureAt, errorCategory }`.
- Zero rows → empty arrays, `source: "ledger"`, `truncated: false`. Never fabricates zero-valued runs.
- Non-finite/invalid timestamps become `null`; no `NaN`/`Infinity` leaks to API/UI.

### C. `lib/sqlite.ts` — seq-level drill-down read

#### `getGoogleSheetsLedgerRowsByRun(runId: string, tab: string | null, limit: number): LedgerDrillRow[]`

- Read-only query on `google_sheets_ledger` filtered by `run_id` (and `tab` when supplied), ordered by `seq DESC`, capped by `limit`.
- Returns `{ seq, tab, runId, reason, errorCategory, delivered, createdAt, updatedAt }` — **no `row_json`**.
- `errorCategory` is computed via `sanitizeAppendError` at the service layer, not in SQL.
- Empty result → `[]`; DB error → `[]` + `logger.warn`.

### D. `lib/services/googleSheets/statusService.ts` (modified)

#### `buildSheetsStatus(...)` (existing, exact name confirmed during implementation)

- Calls `getGoogleSheetsLedgerSummaries(50)` + `summarizePublication` and includes the result as `publication`.
- Failure of the summary read is non-fatal: logs `logger.warn`, sets `publication = { tabs: [], runs: [], source: "ledger", truncated: false, error: "summary_unavailable" }`; existing `status`/`sync` data still returned.

---

## 5. Files to Change

| File | Change Type | Description |
|------|-------------|-------------|
| `lib/sqlite.ts` | Modified | Add read-only `getGoogleSheetsLedgerSummaries` + its row interface. |
| `lib/services/googleSheets/reconciliationService.ts` | **Created** | Pure summarizer + error sanitizer. |
| `lib/services/googleSheets/statusService.ts` | Modified | Add `publication` to status contract. |
| `app/api/admin/google-sheets/status/route.ts` | Modified | Pass `publication` through (no new auth/validation). |
| `app/admin/google-sheets/page.tsx` | Modified | Per-tab last success/failure columns, publication panel, per-tab Retry button, empty/error states. |
| `app/api/admin/google-sheets/publication/route.ts` | **Created** | Admin-gated read-only drill-down route. |
| `app/api/openapi/route.ts` | Modified | Additive `/status` response schema + new `/publication` route. |
| `lib/__tests__/googleSheetsReconciliation.test.ts` | **Created** | Summarizer/sanitizer + drill-down read tests. |
| `lib/__tests__/googleSheetsAdminRoutes.test.ts` | Modified | Assert additive `publication` shape + 401 unchanged + `/publication` validation/auth. |
| `lib/__tests__/googleSheetsSync.test.ts` | Modified | Duplicate-retry guard + partial-failure assertions (missing cases from issue #138). |
| `e2e/admin-google-sheets.spec.ts` | Modified | Publication panel + per-tab Retry route-mock (375px included). |

---

## 6. Dependencies

### New Packages

| Package | Version | Reason |
|---------|---------|--------|
| None | — | — |

### Internal Dependencies

| Module | Function Used | Purpose |
|--------|---------------|---------|
| `@/lib/sqlite` | `getGoogleSheetsLedgerSummaries` | Bounded ledger aggregation |
| `@/lib/logger` | `logger.warn/error` | Non-fatal read failures |
| `@/lib/services/googleSheets/tabs` | `HeaderState`/error code set | Sanitized category vocabulary |
| `@/lib/audit` | `GOOGLE_SHEETS_SYNC_RUN` | Audit the Retry-triggered drain (existing route) |

---

## 7. API Contract

### GET /api/admin/google-sheets/status

**Query Params**: none.

**Response (200)** — additive keys only:

```json
{
  "success": true,
  "status": { "...": "unchanged" },
  "sync": { "...": "unchanged" },
  "publication": {
    "source": "ledger",
    "truncated": false,
    "tabs": [{
      "tab": "daily-rec",
      "expected": 20,
      "written": 18,
      "failed": 2,
      "lastSuccessAt": "2026-12-09T10:04:00.000Z",
      "lastFailureAt": "2026-12-09T10:03:58.000Z",
      "errorCategory": "rate_limited"
    }],
    "runs": [{
      "runId": "uuid-or-null",
      "tab": "daily-rec",
      "expected": 20,
      "written": 18,
      "failed": 2,
      "firstAt": "2026-12-09T10:03:50.000Z",
      "lastAt": "2026-12-09T10:04:00.000Z",
      "lastSuccessAt": "2026-12-09T10:04:00.000Z",
      "lastFailureAt": "2026-12-09T10:03:58.000Z",
      "errorCategory": "rate_limited"
    }]
  }
}
```

**Response (401)**: unchanged — `auth()` gate.

**Response (500)**: unchanged error envelope; `publication.error = "summary_unavailable"` is included when only the summary read failed.

### POST /api/admin/google-sheets/sync

Unchanged contract. Per-tab Retry sends `{ "tabs": ["daily-rec"] }`; response `{ status, tabs: [...], startedAt, finishedAt }` as today.

### GET /api/admin/google-sheets/publication

**Query Params (Zod validated):**
```typescript
{ runId: string (required, 1..200 chars), tab?: TrackerTab, limit?: number (int, 1..200, default 100) }
```

**Response (200):**
```json
{
  "success": true,
  "rows": [{
    "seq": 412,
    "tab": "daily-rec",
    "runId": "uuid-or-null",
    "reason": "failed",
    "errorCategory": "rate_limited",
    "delivered": false,
    "createdAt": "2026-12-09T10:03:50.000Z",
    "updatedAt": "2026-12-09T10:03:58.000Z"
  }],
  "truncated": false
}
```

**Response (400)**: missing/invalid `runId`, unknown `tab`, or non-integer/out-of-range `limit`.
**Response (401)**: non-admin.
**Note**: `row_json` is never returned. Raw provider error text is never returned.

---

## 8. UI/UX Requirements

### Components

| Component | Location | Purpose |
|-----------|----------|---------|
| Admin Google Sheets page | `app/admin/google-sheets/page.tsx` | Add "Last success"/"Last failure" columns, publication panel, per-tab Retry button. |

### States

- **Loading**: existing page skeleton/refresh state reused; publication panel shows reserved-height placeholder.
- **Empty**: "No publication records yet" — never zeros in the cells.
- **Error**: `publication.error = "summary_unavailable"` → inline banner "Publication summary unavailable" with Retry/Refresh action; no raw error text.
- **Data**: counts and timestamps; `—` for missing timestamps; failed count shown as a number, not a fabricated percentage.
- **Drill-down**: each run row has an "Inspect" button loading `GET /publication?runId=…&tab=…`; an expandable table shows `seq`, `delivered`, `errorCategory`, timestamps. Loading = reserved-height placeholder; empty = "No ledger rows for this run"; error = inline message with Retry.
- **Honesty label**: panel caption "Delivery state from local ledger; sheet contents not re-read" unless a later capability adds read-back.

### Responsive

- Desktop 1440px: full table + panel. Tablet 768px: stacked. Mobile 375px: panels single-column, no horizontal overflow (matching existing `e2e/admin-google-sheets.spec.ts:447-468`).

---

## 9. Rules & Guardrails

- [ ] No Prisma in client components; no schema change; no `prisma contract emit`.
- [ ] Admin-only data; no new route bypassing `auth()`.
- [ ] All aggregation in SQL, bounded by `limit`; no unbounded ledger read into JS.
- [ ] Errors sanitized to the `tabs.ts` code set; no provider text, sheet id, token or URL in API/UI/logs.
- [ ] Existing feature flag behaviour and empty-run semantics unchanged.
- [ ] No `console.log`; pino `logger` object syntax only.
- [ ] No exactly-once claim; caption states at-least-once ledger semantics.
- [ ] No write path added; Retry reuses existing `/sync` with `tabs`.
- [ ] Audit via existing `GOOGLE_SHEETS_SYNC_RUN` tag when Retry triggers a drain.

---

## 10. Expected Behavior

1. With 20 ledger rows for `runId=R`, tab `daily-rec`, 18 `delivered=1` and 2 `delivered=0` reason `rate_limited`, `runs[0]` reports `expected:20, written:18, failed:2, errorCategory:"rate_limited"`.
2. With two runs for the same tab, `tabs[0]` aggregates counts and reports the latest success/failure timestamps across both.
3. With an empty ledger, `publication.tabs` and `publication.runs` are `[]`; UI shows the empty state, not `0/0/0` rows.
4. `runId: null` rows are grouped under a `(manual)` key and labelled "manual" in the UI.
5. `sanitizeAppendError("HTTP 429 ... token=...")` returns `rate_limited`; unknown text returns `unknown_error`; no token appears in output.
6. A non-admin `GET /status` returns 401; no `publication` data leaks.
7. Clicking per-tab Retry calls `POST /sync` with exactly `{tabs:[tab]}`; no other tab is drained.
8. Retry of an already-delivered run appends no new rows (existing cursor + delivered guards); verified by test.
9. A failed summary read returns the existing `status`/`sync` payload plus `publication.error`, never a 500 that hides the whole page.
10. Publication panel renders at 375px without horizontal overflow.

---

## 11. Error Handling

| Scenario | Behavior | Log Level |
|----------|----------|-----------|
| Ledger table unreadable | `publication` empty + `error:"summary_unavailable"`; rest of status unchanged | `warn` |
| Malformed `run_id`/timestamp | Group under `(manual)` / `null` timestamp; no throw | `warn` |
| Raw append error text | Sanitized to code set; raw text never returned | `debug` server-only |
| Non-admin status request | 401, no payload | `warn` |
| Retry drain fails | Existing `/sync` 200 with `status:"failed"` + per-tab detail surfaced in UI | `error` |
| DB degraded | Aggregation reads SQLite only; no Prisma call | `warn` if unavailable |

---

## 12. Test Strategy

### Unit Tests (`lib/__tests__/googleSheetsReconciliation.test.ts`)

- [ ] 20 rows / 18 written / 2 failed → exact counts and `errorCategory`.
- [ ] Two runs, same tab → tab-level aggregation + latest timestamps.
- [ ] Empty ledger → empty arrays, no fabricated zeros.
- [ ] `sanitizeAppendError` maps 401/408/429/5xx/unknown and strips secrets.
- [ ] Malformed timestamps → `null`, no `NaN`.
- [ ] Bounded `limit` respected; `truncated: true` when more rows exist.

### Modified Unit Tests

- [ ] `googleSheetsAdminRoutes.test.ts` — `publication` additive shape, 401 unchanged, secret masking unchanged; `/publication` 400 on missing/invalid params, 401 non-admin, 200 with no `row_json`.

### Drill-down Tests

- [ ] `googleSheetsReconciliation.test.ts` — `getGoogleSheetsLedgerRowsByRun` filters by runId + tab, `seq DESC`, `limit`, empty → `[]`, no `row_json`.
- [ ] `e2e/admin-google-sheets.spec.ts` — Inspect button loads `/publication`, renders seq table, empty + error states, 375px.
- [ ] `googleSheetsSync.test.ts` — 408/timeout append, invalid-credential append, duplicate retry no re-append, partial tab failure, degraded DB mode.

### Integration / E2E

- [ ] `e2e/admin-google-sheets.spec.ts` — publication panel data/empty/error states, per-tab Retry posts only `{tabs:[tab]}`, 375px mobile, no console errors.

---

## 13. Performance Considerations

- SQL `GROUP BY` + `LIMIT` (default 50 runs); no full-table JS scan.
- Index reuse: `[tab, seq]` and `[tab, delivered]` (`lib/sqlite.ts:2082-2092`).
- Status route stays synchronous and fast; summary read is a single SQLite query.
- No new cache layer (would add invalidation complexity); reads are cheap and bounded.

---

## 14. Security Considerations

- Admin-only `auth()` gate on `/status`; no new public surface.
- Sheet id masked; OAuth values exposed only as booleans; no tokens in logs/UI/audit.
- Sanitized error categories only; raw provider text never returned.
- No client-side Prisma; no secrets in `NEXT_PUBLIC_*`; no `.env*` reads.
- Zod validates any new input (only `limit` internal constant — no user input added).

---

## 15. Definition of Done

- [ ] Capability plan + spec + plan human-approved.
- [ ] No schema/package/env/prod change.
- [ ] `getGoogleSheetsLedgerSummaries` read-only and bounded.
- [ ] `reconciliationService.ts` pure functions with tests.
- [ ] `/status` returns additive `publication`; `/sync` untouched.
- [ ] Admin UI shows per-tab last success/failure + publication panel + per-tab Retry + seq-level Inspect drill-down with empty/error states.
- [ ] OpenAPI mirror updated.
- [ ] Issue #138 test matrix covered: success, 408/timeout, rate limit, invalid creds, partial writes, duplicate retry, missing headers, degraded DB.
- [ ] `npx tsc --noEmit` clean (0 new errors).
- [ ] `npm run test` all pass; `npm run lint` 0 errors; `npm run quickbuild` pass.
- [ ] Playwright admin Google Sheets spec green incl. 375px; 0 console errors.
- [ ] Docs updated: AGENTS.md version row, CHANGELOG, TODO, Primer, agent-memory, Lessons (if new pattern), session `decisions.md` + `flow.md`, session-todos, handoff.
- [ ] Live-verified on :3000 with admin credentials.
- [ ] Read-back verification explicitly recorded as deferred (capability OPEN QUESTION 1) in the PR/issue comment.
