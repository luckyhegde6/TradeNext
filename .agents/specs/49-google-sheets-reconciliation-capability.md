# Capability Plan (SRS) — Google Sheets Publication Reconciliation (Issue #138)

> **STATUS: DRAFT — human approval required.** Produced by `product-capability` (PRD-to-SRS lane) on 2026-12-09.
> Feature number 49. Branch: `feature/issue-138-sheets-reconciliation`.
> Evidence: four independent read-only investigation streams (producers/encoders, worker/ledger patterns, admin UI/routes, issue validity). No tests or build were run; no production data was read.
> Stronger repo rules win: `.agents/RULES.md`, `.agents/rules/spec-driven-development.md`, `.agents/rules/checklist.md`, `.agents/security-checklist.md`.

## CAPABILITY

An admin operator can prove, from data already on disk, what happened to a Google Sheets publication: how many rows were expected, written and failed for each run and tab, when the last success and failure occurred, and which error category blocked it. The operator can retry one tab without re-running the whole queue and without creating duplicate rows. The capability is read-only over the existing append-only ledger plus additive admin surfaces; it does not change how rows are produced or exported.

## CONSTRAINTS

- **No schema, package, `.env*` or production changes.** This lane is approved for code only after explicit human sign-off; any migration or provider change is a separate approval. `prisma/contract.prisma` and `prisma/migrations/` are out of scope.
- **Append-only, at-least-once is fixed.** `lib/services/googleSheets/syncService.ts:13-30` explicitly declines exactly-once; an external append plus a DB update cannot be atomic. The UI/API must say "at least once", never "exactly once".
- **Row identity today is `google_sheets_ledger.seq` + `run_id` + `tab`** (`lib/sqlite.ts:2082-2092`), not a domain event/signal ID. Do not claim ticker-based idempotency; a re-run with a fresh `runId` appends duplicates by design.
- **Feature flag is restrictive-only.** `isTrackingEnabled()` (`lib/services/googleSheets/auth.ts:39-41`, exact `"true"`) AND DB `enabled` (`configService.ts:80-107`) must keep gating every path. Disabled behaviour (drop rows, status `skipped`) must not change.
- **Empty run = successful-empty** (`exporter.ts:169-172`) is already correct and must be preserved verbatim.
- **Secrets never surface.** Sheet id stays masked; OAuth config is reported as booleans only (`statusService.ts:1-13,94-100`); errors are sanitized to codes from `tabs.ts:138-170` (`auth_failed`, `rate_limited`, …), never raw provider text.
- **Degraded DB mode reads SQLite first.** `WorkerTask.result` / `TaskEvent.metadata` are Prisma-only and invisible in degraded mode; the summary MUST derive from the SQLite ledger (`lib/sqlite.ts:6415-6614`).
- **Existing contracts stay compatible.** `/status`, `/sync`, `/config`, `/metrics`, `/rescan`, `/ledger` shapes are additive-only; no field removed or renamed. OpenAPI mirror (`app/api/openapi/route.ts:1861-2073`) must be updated for additions.
- Admin routes remain `auth()`-gated with 401 for non-admin; all writes audited with existing tags (`lib/audit.ts:131-145`); logging via pino `logger` only.
- Read paths are bounded (explicit limit) — no unbounded ledger scans in a serverless request.

## IMPLEMENTATION CONTRACT

- **Actors**
  - Admin operator at `app/admin/google-sheets/page.tsx` — reads publication state, retries one tab.
  - Producers: daily recommendations (`dailyRecommendationService.ts:872,1791`), swing (`:1162`), screener (`chartinkUnifiedScreenerService.ts:447`), custom scan (`app/api/screener/configs/[id]/run/route.ts:69`), rescan (`rescanService.ts:195`), metrics snapshot (`metrics/route.ts:85`, `worker-service.ts:748`). Producers are **not changed** by this capability.
  - Worker task `google_sheets_rescan` (`degradedTaskRegistry.ts:79,114,262-265`; `worker-service.ts:385-427`).
- **Surfaces**
  - `GET /api/admin/google-sheets/status/route.ts` — additive `publication` block (per-tab last success/failure + bounded run summaries).
  - `GET /api/admin/google-sheets/publication` — **new, read-only, admin-gated**; seq-level drill-down for one run/tab (`?runId=&tab=&limit=`), bounded to 100 rows.
  - `POST /api/admin/google-sheets/sync` — **no code change**; already accepts `{tabs?: string[]}`, used by the new per-tab Retry button.
  - `app/admin/google-sheets/page.tsx` — new columns and a compact publication panel; Retry button per tab.
  - `lib/sqlite.ts` — two new **read-only** SQL reads over `google_sheets_ledger`: grouped aggregation and seq-level rows by `runId` (no writes, no schema change).
  - `lib/services/googleSheets/reconciliationService.ts` — new pure summarizer + error-category sanitizer.
  - `app/api/openapi/route.ts` — additive response schema for `/status`.
- **States and transitions** (all derived, never written by this lane)
  - `queued` → `delivered=0`, reason `pending`/`no-spreadsheet`; `written` → `delivered=1`, reason `appended`; `failed` → `delivered=0`, reason `failed` + sanitized category.
  - `empty` → zero eligible rows, reason `empty`, counted as successful-empty (no failure surface).
  - `retry` → existing Sync-now drain over undelivered seqs; cursor never advances past unreadable rows; no new write path.
- **Interfaces / inputs / outputs** (design contract; exact names fixed in the spec)
  - `getGoogleSheetsLedgerSummaries(limit: number): LedgerSummaryRow[]` in `lib/sqlite.ts` — SQL `GROUP BY run_id, tab`, `COUNT(*)`, `SUM(delivered)`, `MIN(created_at)`, `MAX(updated_at)`, latest failed reason.
  - `summarizePublication(rows: LedgerSummaryRow[]): PublicationSummary` in `reconciliationService.ts` — returns `{ tabs: TabPublication[], runs: RunPublication[] }` with `expected`, `written`, `failed`, `firstAt`, `lastAt`, `lastSuccessAt`, `lastFailureAt`, `errorCategory`, `runId`, `tab`.
  - `sanitizeAppendError(reason: string): string` — maps raw failure text to the `tabs.ts` code set; unknown → `unknown_error`.
  - `getGoogleSheetsLedgerRowsByRun(runId: string, tab: string | null, limit: number): LedgerDrillRow[]` in `lib/sqlite.ts` — read-only, returns `seq`, `tab`, `runId`, sanitized `errorCategory`, `delivered`, `createdAt`, `updatedAt` (no `row_json` payload), bounded.
  - Status response adds `publication` only; existing `status`/`sync` keys unchanged.
- **Data model implications** — none. Reuse `google_sheets_ledger` (`seq`, `tab`, `row_json`, `run_id`, `reason`, `delivered`, `created_at`, `updated_at`) and `GoogleSheetsConfig.tabMarks`. No Prisma model, migration, or contract emit.
- **Security / policy constraints** — admin-only reads; Zod on any new input; no secret values in payload, logs or audit; sanitized categories; no client-side Prisma; no routes calling routes.
- **Observability / operator requirements** — read-only surface needs no new audit tag; reuse `GOOGLE_SHEETS_SYNC_RUN` for the retried drain. Log summary read failures with `logger.warn` and return an explicit empty/error state, never fabricated zeros.

## NON-GOALS

- No changes to producers, row encoders (`rows.ts`), tab registry (`tabs.ts`), feature flag, or export retry/backoff.
- No new provider, no parallel Sheets service, no NSE work.
- No schema migration, package install, `.env*` edit, prod DB write, deploy or merge.
- No new retry orchestration; no exactly-once guarantee; no stable domain `eventId`/`signalId`.
- No stable per-signal dedup — that requires a schema change and a separate approved capability.
- No user-facing "all rows verified on the sheet" claim without read-back (see OPEN QUESTIONS).

## OPEN QUESTIONS

1. **Read-back verification** — issue #138 says "do not treat a successful HTTP response alone as proof of complete publication". Adding a bounded `values.get` read-back after append would change exporter semantics (a failed read-back would leave rows `delivered=0` and cause a re-append → duplicate risk). Include it in this capability, or defer to a follow-up spec? **Default in this draft: deferred**; the summary is ledger-derived and labelled "delivery state from ledger, not sheet contents".
2. **Drill-down depth — RESOLVED 2026-12-09 by user decision:** include seq-level drill-down. Additive read-only `GET /api/admin/google-sheets/publication` with bounded rows (seq, tab, runId, sanitized category, delivered, timestamps); no `row_json` payload. Summaries remain bounded to 50 runs.
3. **Metrics runs have `runId: null`** (`exporter.ts:355-356`). Group as a synthetic `metrics` run keyed by tab + timestamp, or leave `runId: null` and label "manual"? **Default: leave null, label "manual".**
4. **Retention** — ledger pruning (`pruneGoogleSheetsLedger`) may remove old rows, shortening last-success history. Confirm the retention window is acceptable for the "last success" claim.
5. **Spec conflict** — Spec 19 describes 5 event streams including `decisions`; current code has 4 event streams + metrics (`tabs.ts:22-24` says decisions is gone). The capability follows current code; Spec 19 should be corrected in docs, not code.

## HANDOFF

`ready for direct implementation` — human approved the three drafts on 2026-12-09 and resolved OPEN QUESTION 2 (seq-level drill-down added). OPEN QUESTION 1 (read-back verification) is explicitly deferred and the UI labels the panel as ledger delivery state, not verified sheet contents. Question 5 (Spec 19 `decisions` conflict) is a docs correction, not a code blocker. Next lane: `writing-plans` → implement → verify (`npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`) → `docs-workflow` / `docs-updater`. No nested subagents; no `experimental.subagent_depth`; no auto git; no schema/package/env/prod.
