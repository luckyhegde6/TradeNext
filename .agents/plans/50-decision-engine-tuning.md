# Implementation Plan — Decision Engine Tuning (Spec 50)

> **Status: APPROVED 2026-12-12** — user replied `approved` after `Draft proposed defaults`; capability + spec + plan approved with PROPOSED defaults accepted. Chrome-only e2e; Firefox/WebKit not needed. No production schema/data write, no migration/backfill, no package/env change. Execute steps IN ORDER; agent must not run production apply writes.
>
> Generated from spec: `.agents/specs/50-decision-engine-tuning.md` (DRAFT). Save target: `.agents/plans/50-decision-engine-tuning.md`.
> Every unresolved item is `PROPOSED DEFAULT / PENDING APPROVAL` — not product truth. No schema/package/env/prod; no `.env*`; no secrets/PII; no auto git; no nested subagents; no `experimental.subagent_depth`.

## Spec Reference

- **Capability plan (SRS)**: `.agents/specs/50-decision-engine-tuning-capability.md` — DRAFT, handoff `needs product clarification first`, `OPEN QUESTIONS` non-empty; human approval required.
- **Spec**: `.agents/specs/50-decision-engine-tuning.md` — DRAFT; human approval required.
- **Branch**: `feature/50-decision-engine-tuning` (to be created by implementer from latest `main`; not created in this checkpoint).
- **Created**: 2026-12-12.

## Goal

Deliver a separate admin Decision Engine Tuning page for production Daily + Swing: **Phase B read-only analytics + sensitivity** first, then **Phase C runtime manual tuning**, using `select`, `slider`, numeric `input`, and `chart`, reusing `OutboundNotification` history, with no duplicate notification table and no full auto-tune.

## Architecture

Read-only service layer (`paramInventory`, `bounds`, `metrics`) → optional gated `Secret.metadata` persistence (`persistence`) → Node.js admin API routes (Zod + `auth()` + role) → client page with the four chosen controls. No new Prisma model, migration, package, env, or production write. Phase B ships before Phase C; Phase C apply/rollback remains disabled until Phase B evaluation + approvals.

## Tech Stack

Next.js 16 App Router (`runtime="nodejs"`), TypeScript strict, Tailwind 4, Zod 4, existing `chart.js@^4.6.1` / `recharts@^3.10.1`, Jest 30 + Testing Library, Playwright, pino `logger`, `createAuditLog`, `Secret.metadata`, read-only `OutboundNotification`. No new package.

## Global Constraints

- Admin-only server-side `auth()` + `role==='admin'`; Zod at every trust boundary; safe errors; `logger` only; no Prisma in client components.
- No schema/migration/backfill/historical rewrite; no package/env/prod; no production query/write/deploy; no auto git; no commit/push/PR/merge.
- No invented product truth; every open item `PROPOSED DEFAULT / PENDING APPROVAL`; `OPEN QUESTIONS` block implementation.
- No silent numeric change, no prompt-only disguise; immutable `paramSetId`; feature flag default disabled; restore previous known-good; audit every apply/reject/rollback.
- **Do not touch parallel-stream files**: `app/api/admin/notifications/route.ts`, `lib/services/outboundNotificationService.ts`, `lib/sqlite.ts`, all existing `e2e/` specs/tests.
- `npm run test` alone (never chained with `;` on Windows). No tested claim unless command run and observed.

## Review Focus

- Correctness of bounds/invariants and version conflict (lost-update prevention).
- Honest `INSUFFICIENT DATA`: no synthetic chart/metrics; no improvement claim without per-version attribution (none exists today).
- Auth/Zod on all five routes; audit completeness; feature flag default disabled.
- Control types exactly as requested and sourced only from approved server inventory.
- Zero schema/package/env/prod footprint; parallel streams untouched.

---

## Implementation Steps

> Ordered and atomic. Verification commands are for the implementer; **none were run in this checkpoint**. Each Phase C step is gated on the prior approval + Phase B completion.

### Phase 0: Approval gates (BLOCKING — no code)

1. **Confirm human approval** of capability plan, spec, and this plan (separate `approve` verdicts, no auto-approve) → verify: three approvals recorded in handoff/session memory.
2. **Resolve blocking `OPEN QUESTIONS`** from capability §OPEN QUESTIONS for the chosen phase; leave unresolved items `PENDING APPROVAL` → verify: each blocker answered or explicitly deferred.
3. **Confirm local DB availability** (Docker PG16 `:5432` reported healthy by orchestrator; not re-verified here) and that parallel streams' files are untouched → verify: `git status` clean of parallel-stream edits.

### Phase 1: Types + pure resolver/bounds (no schema, no approval needed beyond Phase 0)

4. **Create `lib/services/decision-engine-tuning/types.ts`** — `DecisionParam`, `ParamSet`, `TuningConfig`, `EvaluationMetrics`, `SensitivityResult`, `InsufficientData` per spec §4 → verify: `npx tsc --noEmit` (0 new errors).
5. **Create `lib/services/decision-engine-tuning/paramInventory.ts`** — `getParamInventory()`; seed only *approved* keys from `fallbackAnalysis.ts` (:31/33/51–57/74–132/166–181) and `recommendationLevelEvaluator.ts` (:57–71); exclude retry/batch/pacing/output params by default; unknown → `available:false` → verify: `npx tsc --noEmit` + `npm run test -- decision-engine-tuning`.
6. **Create `lib/services/decision-engine-tuning/bounds.ts`** — `validateParamValue`, `validateParamSet`; reject NaN/Infinity/wrong type/out-of-range/unknown/extra key; enforce `min<max` and proposed invariants (confidence 0–100, vol 1–50, target 1–30%, stop 1–20%) as `PENDING APPROVAL` → verify: targeted Jest bounds suite passes.
7. **Write unit tests** `lib/__tests__/decision-engine-tuning-bounds.test.ts` and `paramInventory.test.ts` (spec §12 cases) → verify: `npm run test -- decision-engine-tuning` passes.

### Phase 2: Read-only metrics + sensitivity (Phase B core)

8. **Create `lib/services/decision-engine-tuning/metrics.ts`** — `computePerformanceMetrics(scope)`, `computeSensitivity(paramSetId, scenario)`; `hitRate`/`return` per proposed definitions; exclude pending/running/skipped and rows missing entry/target/current; Daily + Swing separate; no live NSE call; `INSUFFICIENT DATA` when no attribution/evaluator/samples → verify: `npx tsc --noEmit`.
9. **Write metrics tests** `lib/__tests__/decision-engine-tuning-metrics.test.ts` including the assertion that current data has no `paramSetId` and cannot attribute improvement → verify: `npm run test -- decision-engine-tuning` passes.
10. **Verify no improvement claim** in code/docs; plain statement retained per spec §10 item 11 → verify: review of `metrics.ts` + spec.

### Phase 3: Persistence (GATED — `Secret.metadata` shape + explicit permission)

11. **Inspect actual `Secret.metadata` shape/serialization/concurrency** (`prisma/contract.prisma:1337`; existing `Secret` readers/writers) without reading unknown secrets or printing values → verify: written observation in session `flow.md`.
12. **Create `lib/services/decision-engine-tuning/persistence.ts`** — `readTuningConfig`, `writeTuningConfig` with optimistic version check + atomic write + rollback to previous known-good; proposed KV `{currentParamSetId, paramSets, version, values, baselineId, reason, createdBy, createdAt, status}`; feature flag default disabled; no production write → verify: `npx tsc --noEmit` + mocked persistence test.
13. **Write persistence tests** `lib/__tests__/decision-engine-tuning-persistence.test.ts` — stale version → reject/409; valid write → new version; rollback → known-good; read failure → null; unknown secret never read → verify: `npm run test -- decision-engine-tuning` passes.

### Phase 4: Admin API routes (Zod + admin auth + audit)

14. **Create `app/api/admin/decision-engine-tuning/config/route.ts`** — GET config, `nodejs`, `auth()` + admin, no secrets → verify: route test 401/403/200.
15. **Create `app/api/admin/decision-engine-tuning/metrics/route.ts`** — GET metrics, Zod `scope` enum, `INSUFFICIENT DATA` shape → verify: route test 400 invalid scope + 200 insufficient-data.
16. **Create `app/api/admin/decision-engine-tuning/validate/route.ts`** — POST dry-run, no write, field-level violations → verify: route test asserts no persistence call.
17. **Create `app/api/admin/decision-engine-tuning/apply/route.ts`** and `rollback/route.ts` — POST manual apply/rollback, Zod body (`reason` required, `confirm:true`), version check, disabled flag → 403 → verify: route tests 400/403/409 + audit tag emitted. **(Phase C routes ship disabled behind the flag; applying requires separate approval + Phase B evaluation.)**
18. **Add audit tags** in `lib/audit.ts` (`DECISION_TUNING_PROPOSED/VALIDATED/APPLIED/REJECTED/ROLLED_BACK`, names `PENDING APPROVAL`) via `createAuditLog` with admin id, `paramSetId`, bounded before/after, reason, timestamp, validation result → verify: `npx tsc --noEmit` + audit assertions in route tests.

### Phase 5: Admin UI (Phase B read-only first)

19. **Create `app/admin/decision-engine-tuning/page.tsx`** — server wrapper; auth; fetch via APIs only; no Prisma → verify: `npx tsc --noEmit`.
20. **Create `app/components/decision-engine-tuning/DecisionEngineTuningClient.tsx`** — `select`, `slider` (`range` min/max/step), numeric `input` (`number` min/max/step), `chart`; one Zod-validated value shared by slider+input; preserve original on invalid; disable on unknown bounds/`INSUFFICIENT DATA`; table fallback; no synthetic series → verify: component tests (spec §8/§12).
21. **Add states** loading/empty/error/insufficient-data/data; Phase B all tuning controls disabled/read-only → verify: component tests render each state.
22. **Add nav item** in `app/admin/layout.tsx` (after `AI Agents` or `AI Monitoring`; exact placement `PENDING APPROVAL`) → verify: page reachable from admin sidebar; role guard intact.
23. **Responsive + accessibility check** 375/768/1440, dark/light, keyboard labels → verify: Playwright (DB available) + 0 console errors.

### Phase 6: Phase C manual tuning enablement (GATED — explicit approval after Phase B)

24. **Enable apply/rollback** only after Phase B evaluation + approved param inventory + safe bounds + flag enable decision → verify: recorded approval; flag still default disabled in code.
25. **Wire `persistence.writeTuningConfig`** into apply route with optimistic version + reason + audit; rollback to previous known-good only → verify: integration tests 409 + rollback; no historical row change.
26. **Reuse `OutboundNotification`** via existing service for any admin notice (read-only history reference on page; no writer, no new table, no parallel-stream edits) → verify: grep shows no new notification table/writer.

### Phase 7: Tests + verification (consolidation)

27. **Run full unit suite** → verify: `npm run test` (all pass).
28. **Run typecheck/lint/build** → verify: `npx tsc --noEmit` (0 new errors); `npm run lint` (no errors); `npm run quickbuild`.
29. **Run targeted Playwright once DB available** (`e2e` spec authored by e2e stream, not this checkpoint) → verify: admin flow renders four controls + insufficient-data, responsive, 0 console errors.

### Phase 8: Documentation + handoff

30. **Update docs** per Documentation Checklist → verify: each file updated.
31. **Create session memory** `decisions.md` + `flow.md` with capability/spec/plan references, approvals, deviations → verify: files present.
32. **Hand off for explicit approval before any implementation/commit** → verify: implementer confirms approval; no auto git.

---

## Test Strategy

### Unit Tests (Required)

| Test | File | What It Verifies |
|------|------|------------------|
| Approved-only inventory; unknown disabled | `decision-engine-tuning-paramInventory.test.ts` | No invented params |
| NaN/Infinity/type/range/min>=max/extra key | `decision-engine-tuning-bounds.test.ts` | Validation + invariants |
| Version conflict / valid write / rollback / read failure | `decision-engine-tuning-persistence.test.ts` | Lost-update + recovery |
| Exclusions + insufficient-data + no attribution | `decision-engine-tuning-metrics.test.ts` | Honest metrics |
| Audit on propose/validate/apply/reject/rollback | route tests | Traceability |

### Integration Tests (API Routes)

| Test | What It Verifies |
|------|------------------|
| 401 unauth / 403 non-admin on all five routes | Auth |
| GET config/metrics approved shapes; invalid scope 400 | Zod + shape |
| POST validate no-write; apply stale 409 / empty reason 400 / disabled 403 | Dry-run + gating |
| POST rollback restores known-good without rewriting history | Reversibility |

### E2E (by e2e stream only, once DB available)

| Test | What It Verifies |
|------|------------------|
| Four control types render; insufficient-data state; Phase B disabled | UI contract |
| Responsive 375px; 0 console errors | UI quality |

---

## Verification Checklist

```bash
npx tsc --noEmit                         # 0 new errors
npm run test                             # all pass (RUN ALONE)
npm run lint                             # no errors
npm run quickbuild                       # production build succeeds
```

Targeted Playwright once DB available: `npx playwright test e2e/decision-engine-tuning.spec.ts` (spec authored by e2e stream). `npx playwright show-report` for diagnosis. **No command was run in this checkpoint** — all are implementer gates.

---

## Success Criteria

- Capability/spec/plan human-approved; blocking `OPEN QUESTIONS` resolved.
- Phase B read-only metrics + sensitivity ship with honest `INSUFFICIENT DATA`; no synthetic series or improvement claim.
- Phase C apply/rollback works with optimistic version, reason, audit, feature flag default disabled, rollback to known-good; enabled only after approval.
- UI uses `select`, `slider`, numeric `input`, `chart`; controls sourced from approved inventory; responsive + accessible; admin-only.
- `OutboundNotification` reused; no duplicate table; parallel-stream files untouched.
- All verification commands pass; docs updated; live-verified :3000 once DB available.

## Rollback

- **Code**: feature is additive behind a default-disabled flag; disable flag → previous runtime behavior preserved. Revert the feature branch if needed (implementer/human action, never auto).
- **Config**: `POST rollback` restores previous known-good `paramSetId` from `Secret.metadata` version history; no historical rewrite; audit tag emitted.
- **Data**: no schema/migration/backfill → nothing to reverse in DB. No production write in this plan.

---

## Risks & Tradeoffs

| Risk | Mitigation | Deferred |
|------|------------|----------|
| No `paramSetId` → cannot prove improvement | Honest `INSUFFICIENT DATA`; no numeric claim; attribution needs separate approval | Yes (Phase C/evaluation) |
| `Secret.metadata` shape/concurrency unknown | Inspect first; optimistic version; mocked tests; no production write | Partially |
| Bounds not approved → arbitrary values | Server-side Zod + invariants; disabled controls for unknown bounds | Yes (human approval) |
| Parallel-stream file conflicts | Explicit do-not-touch list; read-only notification reuse | No |
| Late/non-morning delivery observed | Out of scope (scheduler work); recorded as not a UI regression | Yes |
| UI drift / synthetic charts | Server-provided data only; table fallback; tests | No |

---

## Documentation Checklist

- [ ] **AGENTS.md** — version row
- [ ] **CHANGELOG** — `.agents/changelog/versions-v3.XX.md` detail + index
- [ ] **TODO.md** — Spec50 row update (capability/spec/plan status)
- [ ] **Primer.md** — current project status
- [ ] **agent-memory.md** — activity log entry
- [ ] **Lessons.md** — new lesson if pattern discovered
- [ ] **Session memory** — `decisions.md` + `flow.md`
- [ ] **session-todos.md** — current session updated
- [ ] **handoffs/active/latest.md** — resume context

---

## Pre-Commit Gate

> Must pass before any commit. **No commit is authorized in this checkpoint.**

1. `npx tsc --noEmit` — 0 new errors
2. `npm run test` — all pass
3. `npm run lint` — no errors
4. `git status` — no junk artifacts, no secrets in diff
5. Documentation updated per checklist above
6. Engineering checklist (`.agents/rules/checklist.md`) validated

---

## Handoff

This is a DRAFT plan. **Ask the human to review the capability plan, spec, and this plan, resolve blocking `OPEN QUESTIONS`, and give explicit `approve` before any implementation.** Approval of this plan does not waive separately required schema/package/env/prod permissions (none are granted here) or execution-mode choice. Next lane after approval: create `feature/50-decision-engine-tuning` from latest `main`, execute steps IN ORDER, verify each step, then `docs-workflow`/`docs-updater`. No auto git; no nested subagents; no `experimental.subagent_depth`. **Not tested — no commands were run and no code was written in this checkpoint.**
