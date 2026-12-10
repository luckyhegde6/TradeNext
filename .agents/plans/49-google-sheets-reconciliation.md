# Implementation Plan — Google Sheets Publication Reconciliation

> Generated from spec: `.agents/specs/49-google-sheets-reconciliation.md`
> Status: **DRAFT — awaiting human approval**. No implementation has started.
> Save to `.agents/plans/49-google-sheets-reconciliation.md`

## Spec Reference

- **Capability plan (SRS)**: `.agents/specs/49-google-sheets-reconciliation-capability.md` — `product-capability` artifact; human approval required; open questions 1–2 need a product decision.
- **Spec**: `.agents/specs/49-google-sheets-reconciliation.md`
- **Branch**: `feature/issue-138-sheets-reconciliation` (created from `main` 2026-12-09)
- **Created**: 2026-12-09
- **GitHub issue**: #138 (P0)

---

## Global Constraints

- No schema, package, `.env*`, production, deploy or merge changes. No `prisma contract emit`, no migration.
- No producer/encoder/tab-registry/feature-flag changes. Retry reuses the existing `/sync` route.
- Secrets never in logs/UI; sanitized error categories only; admin-only reads.
- TDD: write the failing test first, then the minimal implementation.
- `npm run test` runs **alone** (Windows `;` quirk). Kill dev server before `quickbuild`.
- No auto commit/push/PR/close — all git ops require the explicit user instruction for this issue, after approval.

## Implementation Steps

> Ordered, atomic. Each step has a checkable result.

### Phase 1: Read-only ledger aggregation (TDD)

1. **Write failing tests** for `getGoogleSheetsLedgerSummaries(limit)` in a new `lib/__tests__/googleSheetsReconciliation.test.ts`: 20/18/2 counts, two-run grouping, empty ledger, `limit`/`truncated`, malformed timestamp → `null` → verify: `npx jest lib/__tests__/googleSheetsReconciliation.test.ts --runInBand` fails RED.
2. **Implement `getGoogleSheetsLedgerSummaries`** in `lib/sqlite.ts` (read-only SQL `GROUP BY run_id, tab`, bounded `LIMIT`, returns `[]` + `logger.warn` on error) → verify: targeted Jest GREEN, `npx tsc --noEmit` 0 new errors.

### Phase 2: Pure summarizer (TDD)

3. **Write failing tests** for `summarizePublication` + `sanitizeAppendError` (401/408/429/5xx/unknown, secret stripping, no `NaN`, zero rows) → verify: targeted Jest RED.
4. **Implement `lib/services/googleSheets/reconciliationService.ts`** (pure functions, code set from `tabs.ts:138-170`) → verify: targeted Jest GREEN, `npx tsc --noEmit` clean.

### Phase 3: Status API (additive)

5. **Write failing route test** in `lib/__tests__/googleSheetsAdminRoutes.test.ts`: `publication` shape present, existing keys unchanged, 401 unchanged, masking unchanged, `summary_unavailable` fallback → verify: targeted Jest RED.
6. **Wire `publication`** into `lib/services/googleSheets/statusService.ts` and `app/api/admin/google-sheets/status/route.ts` (non-fatal read failure) → verify: targeted Jest GREEN, `npx tsc --noEmit` clean.
7. **Update OpenAPI mirror** `app/api/openapi/route.ts` with additive `/status` response schema + new `/publication` route → verify: `node scripts/dev-checks/check-swagger.mjs` (or repo equivalent) + `npx tsc --noEmit`.

### Phase 3b: Seq-level drill-down (approved addition)

7a. **Write failing tests** for `getGoogleSheetsLedgerRowsByRun(runId, tab, limit)` in `googleSheetsReconciliation.test.ts` (runId+tab filter, `seq DESC`, `limit`, empty → `[]`, no `row_json`) and for the new route in `googleSheetsAdminRoutes.test.ts` (400 missing/invalid params, 401 non-admin, 200 rows) → verify: targeted Jest RED.
7b. **Implement the read-only SQLite read** in `lib/sqlite.ts` and the admin-gated route `app/api/admin/google-sheets/publication/route.ts` (Zod query validation, sanitized categories, bounded 100/max 200, no `row_json`) → verify: targeted Jest GREEN, `npx tsc --noEmit` clean.

### Phase 4: Admin UI

8. **Write failing E2E** in `e2e/admin-google-sheets.spec.ts`: publication panel data/empty/error, per-tab Retry posts `{tabs:[tab]}` only, 375px, 0 console errors → verify: `npx playwright test e2e/admin-google-sheets.spec.ts` RED (with dev server up).
9. **Implement UI** in `app/admin/google-sheets/page.tsx`: last-success/failure columns, publication panel with honesty caption, per-tab Retry button calling existing `/sync` → verify: E2E GREEN, `npx tsc --noEmit` clean.

### Phase 5: Issue #138 missing test cases

10. **Add tests** to `googleSheetsSync.test.ts`: 408/timeout append, invalid-credential append, duplicate retry no re-append, partial tab failure, degraded DB → verify: `npx jest lib/__tests__/googleSheetsSync.test.ts --runInBand` GREEN.
11. **Run full gates** → verify: `npx tsc --noEmit` clean · `npm run test` all pass · `npm run lint` 0 errors · `npm run quickbuild` pass (dev server killed first) · `node scripts/dev-checks/check-doc-sizes.mjs` OK.

### Phase 6: Documentation (mandatory)

12. **Update docs**: AGENTS.md version row + `.agents/CHANGELOG.md`/`.agents/changelog/versions-v3.65.md`, TODO.md, Primer.md, agent-memory.md, Lessons.md (if new pattern), `session-todos.md`, `.agents/handoffs/active/latest.md` → verify: `git diff --check` clean; doc-size check OK.
13. **Create session memory** `.agents/sessions/2026-12-09-issue-138-sheets-reconciliation/{decisions.md,flow.md}` with spec/plan references and the read-back deferral decision → verify: both files exist.

### Phase 7: Human gate + git ops (NOT started by agent)

14. **Present diff for human review**; record which capability OPEN QUESTIONS were answered → verify: explicit human approval.
15. **Commit / push / PR / close #138** — only on explicit user instruction → verify: PR URL recorded; issue closed with a comment stating "ledger-derived delivery state; sheet-content read-back deferred".

---

## Test Strategy

### Unit Tests (Required)

| Test | File | What It Verifies |
|------|------|------------------|
| Ledger aggregation 20/18/2 | `googleSheetsReconciliation.test.ts` | Counts + category |
| Two runs, same tab | `googleSheetsReconciliation.test.ts` | Tab-level aggregation |
| Empty ledger | `googleSheetsReconciliation.test.ts` | No fabricated zeros |
| Sanitizer strips secrets | `googleSheetsReconciliation.test.ts` | Security boundary |
| `limit`/`truncated` | `googleSheetsReconciliation.test.ts` | Bounded read |
| `publication` additive + 401 | `googleSheetsAdminRoutes.test.ts` | Contract compatibility |
| 408 / invalid creds / duplicate retry / partial / degraded | `googleSheetsSync.test.ts` | Issue #138 test matrix |

### E2E Tests (UI change)

| Test | What It Verifies |
|------|------------------|
| Panel data/empty/error | All UI states |
| Per-tab Retry body | Only the clicked tab drained |
| 375px mobile | No horizontal overflow |
| Console errors | 0 |

---

## Verification Checklist

```bash
npx tsc --noEmit
npm run test
npm run lint
npm run quickbuild
node scripts/dev-checks/check-doc-sizes.mjs
git diff --check
```

Plus: admin Google Sheets E2E (`npx playwright test e2e/admin-google-sheets.spec.ts`), dev server killed after.

---

## Risks & Tradeoffs

| Risk | Mitigation | Deferred |
|------|------------|----------|
| "HTTP success ≠ proof" remains unmet without read-back | Panel caption states ledger is delivery state, not sheet contents; capability OPEN QUESTION 1 | Yes — separate spec |
| Retry can re-append in-flight crash window | Existing at-least-once semantics documented; no exactly-once claim | Yes |
| `runId: null` metrics rows | Grouped as `(manual)`, labelled | No |
| Ledger pruning shortens last-success history | Bounded 50-run window; retention question raised in capability | Yes |
| New SQL aggregation on large ledger | `GROUP BY` + `LIMIT`, indexed columns | No |
| UI shift from new columns | Reserved-height placeholders; E2E 375px | No |

---

## Documentation Checklist

- [ ] **AGENTS.md** — version row in table
- [ ] **CHANGELOG** — `.agents/changelog/versions-v3.65.md` detail + index update
- [ ] **TODO.md** — issue #138 row
- [ ] **Primer.md** — current project status
- [ ] **agent-memory.md** — activity log entry
- [ ] **Lessons.md** — new lesson (if pattern discovered)
- [ ] **Session memory** — `decisions.md` + `flow.md`
- [ ] **session-todos.md** — current session updated
- [ ] **handoffs/active/latest.md** — resume context

---

## Pre-Commit Gate

1. `npx tsc --noEmit` — 0 new errors
2. `npm run test` — all pass
3. `npm run lint` — 0 errors
4. `git status` — no junk artifacts, no secrets in diff
5. Documentation updated per checklist above
6. Engineering checklist (`.agents/rules/checklist.md`) validated
7. Explicit human approval of capability plan + spec + plan

**No commit or push is part of this plan until the user explicitly instructs it.**
