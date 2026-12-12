# Spec Document — Decision Engine Tuning (Spec 50)

> **Status: APPROVED 2026-12-12** — user replied `approved` after `Draft proposed defaults`; capability + this spec + plan approved with PROPOSED defaults accepted. Chrome-only e2e; Firefox/WebKit not needed. No production schema/data write, no migration/backfill, no package/env change; `Secret.metadata` apply is admin-only code path after deploy.
>
> **Capability plan (SRS):** `.agents/specs/50-decision-engine-tuning-capability.md` — DRAFT, handoff `needs product clarification first`, `OPEN QUESTIONS` non-empty. This spec is a downstream DRAFT only; it does **not** resolve, answer, or approve any capability `OPEN QUESTION`.
>
> **No product truth invented.** Every item not explicitly chosen by the user is labeled `PROPOSED DEFAULT` or `PENDING APPROVAL` and is not a commitment. No schema, package, environment, production, or other sensitive change is authorized. No secrets/PII. No auto git; no nested subagents; no `experimental.subagent_depth`.
>
> **Parallel streams — do not touch:** `app/api/admin/notifications/route.ts`, `lib/services/outboundNotificationService.ts`, `lib/sqlite.ts`, and all `e2e/` specs/tests are owned by separate TDD/e2e streams. This spec references them only as read-only context.

---

## 1. Overview

**What** (user-chosen): A separate admin **Decision Engine Tuning** page for production **Daily + Swing** prediction parameters. **Phase B = read-only analytics + sensitivity**; then **Phase C = runtime manual tuning**. UI must use `select`, `slider`, numeric `input`, and `chart` (user-chosen control types; they do not imply any specific param is tunable). Existing `OutboundNotification` history is reused to inspect relevant notifications; **no duplicate notification table**. **Full auto-tune is deferred**; a later objective preference of hit rate + return within safe bounds is recorded only as `PROPOSED DEFAULT / PENDING APPROVAL`.

**Why**: No current admin surface exposes the in-scope prediction constants, their provenance, or attributable performance. A read-only production aggregate query (recorded by the orchestrator in `.agents/sessions/2026-12-11-72df774a/decision-engine-tuning-investigation.md`; **not re-run in this checkpoint**) observed `daily_recommendations` telegram `sent=5` last `2026-12-10T18:47:30Z` (≈00:17 IST 11 Dec) / `failed=3`, and `swing_recommendations` `sent=3` at `2026-12-11T16:17Z`/`17:25Z`/`18:21Z` / `failed=2`. This confirms **late / non-morning delivery**, consistent with the documented scheduler/cold-start behavior — **not a UI regression**. No messages or recipient IDs were queried; this spec adds no production query or message-content access.

**Scope**:
- IN: read-only parameter inventory + provenance; read-only performance metrics and sensitivity with explicit `INSUFFICIENT DATA`; immutable parameter-version (`paramSetId`) model in config only; manual, version-checked, audited, reversible apply/rollback in Phase C; reuse of `OutboundNotification` history as a read-only reference; admin UI with the four chosen control types.
- OUT: full auto-tune; changing prediction formulas, prompts, screener universe, model/provider/secrets, schedules, Telegram content/timing, notification taxonomy; schema/migration/backfill/historical rewrite; production query/write/deploy; package/env changes; notification `userId` FK or new notification table; the parallel streams' files.

**Capability plan (SRS)**: `.agents/specs/50-decision-engine-tuning-capability.md`. Its `CONSTRAINTS`, `IMPLEMENTATION CONTRACT`, `NON-GOALS`, and `OPEN QUESTIONS` are inherited. Conflicts are flagged, not smoothed over (notably: `Secret.metadata` runtime tuning without per-version attribution cannot prove improvement — stated plainly in §10/§12).

**Depends on**: existing admin auth/layout, `Secret`, `AuditLog`, `OutboundNotification`, and performance data. Local Docker PG16 (`:5432`) was reported healthy by the orchestrator; Playwright is deferred until a DB is available. Nothing in this spec creates a schema or package.

---

## 2. Routes

All new routes below are `PROPOSED DEFAULT / PENDING APPROVAL` — exact paths, names, and shapes are not approved. All are `export const runtime = "nodejs"`, `auth()` + `role === "admin"`, Zod-validated, safe errors.

### New Routes (PROPOSED DEFAULT / PENDING APPROVAL)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin/decision-engine-tuning/config` | admin | Read-only param inventory + current/baseline + version + bounds; no secrets |
| GET | `/api/admin/decision-engine-tuning/metrics` | admin | Read-only Daily/Swing performance + sensitivity; `INSUFFICIENT DATA` when unattributed |
| POST | `/api/admin/decision-engine-tuning/validate` | admin | Dry-run: Zod + bounds + version + invariant check; no write |
| POST | `/api/admin/decision-engine-tuning/apply` | admin | Manual, version-checked, reason-required config version write (Phase C only) |
| POST | `/api/admin/decision-engine-tuning/rollback` | admin | Restore previous known-good `paramSetId`; no historical rewrite |

### Modified Routes

None. Explicitly **not modified**: `app/api/admin/notifications/route.ts`, `/api/admin/ai/config`, any recommendations/swing/performance route, any CronJob/WorkerTask route. Existing `GET/PATCH /api/admin/notifications` and `/admin/utils/notifications` are read-only context only.

---

## 3. Database Schema

**No new or modified Prisma models.** `n/a — no schema change is authorized in this spec.` Justification: persistence is proposed entirely in `Secret.metadata` (key `decision_engine_tuning`) plus `AuditLog` and read-only `OutboundNotification` reuse; no `paramSetId` column, no `DecisionEngineConfig`/`DecisionParamSet`/`DecisionEvaluation` model, no SQLite mirror/sink/contract change, no migration, no backfill.

Verified existing models reused as-is (`prisma/contract.prisma`): `AuditLog` (line 282), `OutboundNotification` (line 995), `Secret` (line 1337); plus read-only performance entities `RecommendationTracker`, `DailyRecommendationStock`, `RecommendationStatusHistory`, `RecommendationArchive`, `RecommendationPerformance`, `SwingSignal`. No `paramSetId` exists anywhere in repo source (repo-wide grep confirmed), so no per-version attribution is possible from current rows.

### Migration Notes

`n/a — no migration planned or permitted.` Any future schema work is a separately approved capability/spec.

---

## 4. Functions to Implement

All signatures are `PROPOSED DEFAULT / PENDING APPROVAL`. Files use kebab-case and `@/lib` imports; explicit return types; no `any`.

### A. `lib/services/decision-engine-tuning/paramInventory.ts`

- `getParamInventory(): DecisionParam[]` — server-provided allow-list only; each entry carries `key,label,unit,source,affects,current,baseline,min,max,step?,default`. Unknown values stay `OPEN`/disabled; never guessed.
- Proposed source constants (verified in code; **inclusion as tunable is PENDING APPROVAL**):
  - `lib/services/ai/fallbackAnalysis.ts`: `FALLBACK_MIN_CONFIDENCE=40` (:33), `FALLBACK_MAX_CONFIDENCE=65` (:31); volatility clamp `vol = clamp(volatility20 ?? 5, 2, 25)`, `targetPct = clamp(vol*0.015, 0.05, 0.15)`, `stopPct = clamp(vol*0.01, 0.03, 0.08)` (:51–57); daily `score = changePercent + momentum20*0.25` and confidence components capped at `25` (:121–132); daily fallback horizon `abs(changePercent) > 3 → short`, `distanceFrom20dHigh > 5 → long`, else `medium` (:181); Swing directions `changePercent > 1.5 && momentum20 > 5 → LONG`, `< -1.5 && momentum20 < -5 → SHORT`, else `OBSERVE` (:74+); Swing confidence components capped `25/25/12` and `distanceFrom20dHigh > 10 → -10` (:78–101, :166–169).
  - `lib/services/recommendationLevelEvaluator.ts`: `DIRECTION_DEFAULTS` BUY/SELL `targetPct=0.1`, `stopLossPct=0.05`, HOLD legacy `0.05/0.05` (:57–64); `MIN_LEVEL_MULTIPLIER=0.3`, `MAX_LEVEL_MULTIPLIER=3` (:70–71).
  - **Excluded by default**: `BATCH_SIZE`, `CONCURRENCY`, retry/delay/timeout/pacing and output-only constants in `recommendation-agent.ts` / `swing-agent.ts`, `SWING_TOP_N` selection bound. Whether any of these become tunable is a separate `PENDING APPROVAL` question.

### B. `lib/services/decision-engine-tuning/bounds.ts` (pure)

- `validateParamValue(p: DecisionParam, value: number): Result<void, TuningError>` — reject NaN/Infinity, wrong type, out-of-range, unknown key, extra key; enforce `min < max` and approved units.
- `validateParamSet(values: Record<string, number>, inventory: DecisionParam[]): Result<void, TuningError>` — invariants + `PENDING APPROVAL` bounds; **proposed invariant set**: confidence `0–100`, volatility `1–50`, target `1%–30%`, stop `1%–20%`, `min < max`, target/stop defaults within their clamps. These numbers are proposals, not approved policy.

### C. `lib/services/decision-engine-tuning/persistence.ts` (gated by approval)

- `readTuningConfig(): Promise<TuningConfig | null>` — reads `Secret.name='decision_engine_tuning'` `metadata`; unknown secrets are never read or printed.
- `writeTuningConfig(input: { version: number; values: Record<string, number>; reason: string; adminId: number }): Promise<TuningConfig>` — optimistic version check; atomic write; `409` on stale version; rollback to previous known-good `paramSetId`; no historical rewrite.
- Proposed metadata KV: `{ currentParamSetId, paramSets: Record<id, ParamSet>, version, values, baselineId, reason, createdBy, createdAt, status }`. Shape must be verified against actual `Secret.metadata` serialization and concurrency before any write. Feature flag default **disabled**; production writes require explicit permission.

### D. `lib/services/decision-engine-tuning/metrics.ts` (read-only)

- `computePerformanceMetrics(scope: "daily" | "swing"): Promise<EvaluationMetrics>` — returns `INSUFFICIENT DATA` unless the approved metric definition + attribution exist.
- `computeSensitivity(paramSetId: string, scenario: string): Promise<SensitivityResult | InsufficientData>` — only with a real evaluator + historical/replay data + holdout; no synthetic series.
- Proposed metric definitions (`PENDING APPROVAL`): `hitRate = terminal eligible picks with status targetAchieved / eligible terminal`, eligible terminal = `targetAchieved | stopLossHit | expired | closed`; exclude `pending/running/skipped` and rows lacking entry/target/current; `return = average returnPercent` over the same eligible set; Daily and Swing computed separately; no live NSE assertions.

### E. Audit + notification reuse

- Audit tags added in `lib/audit.ts` via existing `createAuditLog`: `DECISION_TUNING_PROPOSED`, `DECISION_TUNING_VALIDATED`, `DECISION_TUNING_APPLIED`, `DECISION_TUNING_REJECTED`, `DECISION_TUNING_ROLLED_BACK` — with admin id, `paramSetId`, bounded before/after values, reason, timestamp, validation result. Names `PENDING APPROVAL`.
- No notification writer. If an admin notice is needed, reuse `OutboundNotification` via the existing service (do **not** touch the parallel-stream file); no new table.

---

## 5. Files to Change

| File | Change Type | Description |
|------|-------------|-------------|
| `lib/services/decision-engine-tuning/paramInventory.ts` | **Created** | Approved param allow-list + provenance |
| `lib/services/decision-engine-tuning/bounds.ts` | **Created** | Pure validation + invariants |
| `lib/services/decision-engine-tuning/persistence.ts` | **Created** | `Secret.metadata` read/write + version check (gated) |
| `lib/services/decision-engine-tuning/metrics.ts` | **Created** | Read-only metrics + sensitivity + insufficient-data |
| `lib/services/decision-engine-tuning/types.ts` | **Created** | Shared `DecisionParam`/`ParamSet`/`EvaluationMetrics` types |
| `app/api/admin/decision-engine-tuning/config/route.ts` | **Created** | GET config |
| `app/api/admin/decision-engine-tuning/metrics/route.ts` | **Created** | GET metrics |
| `app/api/admin/decision-engine-tuning/validate/route.ts` | **Created** | POST dry-run |
| `app/api/admin/decision-engine-tuning/apply/route.ts` | **Created** | POST manual apply (Phase C) |
| `app/api/admin/decision-engine-tuning/rollback/route.ts` | **Created** | POST rollback (Phase C) |
| `app/admin/decision-engine-tuning/page.tsx` | **Created** | Admin page (Phase B read-only first) |
| `app/components/decision-engine-tuning/DecisionEngineTuningClient.tsx` | **Created** | `select`/`slider`/numeric `input`/`chart` UI |
| `app/admin/layout.tsx` | Modified | Add nav item (only after approval) |
| `lib/audit.ts` | Modified | Add audit tags |
| `lib/__tests__/decision-engine-tuning-*.test.ts` | **Created** | Resolver/bounds/routes/persistence/metrics/rollback tests |
| `e2e/decision-engine-tuning.spec.ts` | **Created** by e2e stream only | Admin flow; **not authored in this checkpoint** |

**Not touched**: `prisma/contract.prisma`, any migration, `package.json`, any `.env*`, `app/api/admin/notifications/route.ts`, `lib/services/outboundNotificationService.ts`, `lib/sqlite.ts`, existing `e2e/` specs.

---

## 6. Dependencies

### New Packages

| Package | Version | Reason |
|---------|---------|--------|
| None | — | `chart.js@^4.6.1` (`package.json:75`) and `recharts@^3.10.1` (`:95`) already installed; reuse after verification, no install. |

### Internal Dependencies

| Module | Function Used | Purpose |
|--------|---------------|---------|
| `@/lib/prisma` (server only) | `Secret` / `AuditLog` / `OutboundNotification` access | Persistence + audit + notification reuse |
| `@/lib/audit` | `createAuditLog` | Every apply/reject/rollback |
| `@/lib/logger` | `logger.info/warn/error` | Structured logging only |
| `lib/services/ai/fallbackAnalysis.ts` | exported constants | Param provenance (read-only) |
| `lib/services/recommendationLevelEvaluator.ts` | exported defaults/multipliers | Param provenance (read-only) |
| `lib/services/recommendationPerformanceService.ts` | `getPerformanceList` | Read-only performance reference |
| `lib/services/recommendationPerformanceService`/`swingPerformanceService` | `checkRecommendationPerformance` / `checkSwingPerformance` | Existing evaluation reference (not modified) |

---

## 7. API Contract

All shapes are `PROPOSED DEFAULT / PENDING APPROVAL`.

### GET `/api/admin/decision-engine-tuning/config`

- Response (200): `{ success: true, data: { version, paramSetId, params: DecisionParam[], scope: "daily"|"swing", featureFlag: "disabled"|"enabled" } }`
- Params with unknown `min/max/step/unit` are returned with `available:false` for UI disablement.

### GET `/api/admin/decision-engine-tuning/metrics`

- Query: `scope=daily|swing` (Zod enum), optional `paramSetId`.
- Response (200): `{ success: true, data: { scope, paramSetId?, sampleCount, hitRate?, averageReturnPct?, status: "ok"|"insufficient-data", reason? } }`
- `hitRate`/`averageReturnPct` are **omitted** unless the metric definition and attribution are approved; never synthesized.

### POST `/api/admin/decision-engine-tuning/validate`

- Body (Zod): `{ scope, values: Record<string, number>, version: number, reason?: string }`
- Response (200): `{ success: true, data: { valid: true, violations: [], resolved: DecisionParam[] } }` or `valid:false` with field-level violations. No write.

### POST `/api/admin/decision-engine-tuning/apply`

- Body (Zod): `{ scope, values, version, reason: string (required, non-empty), confirm: true }`
- Response (200): new `TuningConfig`; (409): `{ success:false, error:"Stale version" }`; (400): Zod/bounds violation. Disabled flag → 403.

### POST `/api/admin/decision-engine-tuning/rollback`

- Body (Zod): `{ scope, targetParamSetId, version, reason, confirm: true }`
- Response (200): restored config; no historical rewrite.

Common errors: unauthenticated → `401`; non-admin → `403`; invalid input → `400`; internal failure → generic `502` with full detail server-side only. No secrets/PII in responses.

---

## 8. UI/UX Requirements

### Components

| Component | Location | Purpose |
|-----------|----------|---------|
| `DecisionEngineTuningClient.tsx` | `app/components/decision-engine-tuning/` | `select` (scope/param set/param key/metric), `slider` (`range` with `min/max/step`), numeric `input` (exact value), `chart` (performance + sensitivity) |
| Page | `app/admin/decision-engine-tuning/page.tsx` | Server wrapper; auth + data via APIs |

Existing patterns to follow: `app/admin/layout.tsx` role guard (`useSession`, `role==='admin'`, `:43–60`) and nav (`:9–34`); nested sidebar pattern in `app/admin/utils/layout.tsx`; control pattern in `app/admin/ai/page.tsx` (`select` `:369`, `type="range" min/max/step` `:417–420`, numeric `type="number" min/max/step` `:434–437`). No Decision Engine Tuning page/route/nav exists today (repo-wide grep confirmed).

### Controls (user-chosen types; values from approved server inventory only)

- **`select`**: Daily/Swing, param set, param key, baseline/candidate, chart metric; options only from server-provided approved inventory — no hardcoded invented keys.
- **`slider`** (`type="range"`) + numeric **`input`** (`type="number"`): edit one Zod-validated value between approved `min/max/step`; keep in sync; preserve original on invalid; block out-of-range submit; rely on server revalidation; no silent clamp/truncate. Unknown bounds → control disabled + `INSUFFICIENT DATA`.
- **`chart`**: verified performance + sensitivity only; current/baseline/candidate + unit + source + `paramSetId` + sample count + staleness + accessible table fallback; no synthetic series.

### States

- **Loading**: skeleton. **Empty**: no approved params/data. **Error**: message + retry. **Insufficient data**: explicit `INSUFFICIENT DATA` (no fake chart, no numeric claim). **Data**: control + chart + attribute lines.
- Phase B: all tuning controls `disabled`/read-only. Phase C: enable only after approvals.

### Responsive / Accessibility

- Desktop 1440px / tablet 768px / mobile 375px, no horizontal overflow; dark/light; keyboard-operable controls; labelled inputs; table fallback for chart.

---

## 9. Rules & Guardrails

- [ ] No Prisma in client components; no business logic in UI; server components don't import Prisma.
- [ ] `export const runtime = "nodejs"`; admin `auth()` + `role==='admin'` on every route.
- [ ] All external input validated with Zod; no unvalidated params; no silent failures.
- [ ] Bounds/invariants enforced server-side; stale version and duplicate/unknown keys rejected.
- [ ] `paramSetId` immutable; candidate evaluation cannot rewrite history; no silent numeric change.
- [ ] Errors return safe defaults, never expose internals; `logger` only (no `console.log`).
- [ ] No secrets/PII in source, logs, output, or docs; no `.env*`.
- [ ] No schema/package/env/prod; no production query/write; no deploy; no auto git.
- [ ] Audit every propose/apply/reject/rollback; reuse `OutboundNotification`; no duplicate table.
- [ ] Feature flag default disabled; invalid config never starts a run; restore previous known-good on failure.
- [ ] No live NSE value assertions in tests; no synthetic chart series.
- [ ] No changes to parallel-stream files.

---

## 10. Expected Behavior

1. `getParamInventory()` returns only approved params with `current/baseline/unit/source/min/max/step`; unknown values are `available:false`.
2. `validateParamValue` rejects NaN, Infinity, wrong type, out-of-range, and `min >= max`; accepts an in-range value.
3. GET config returns 401 unauthenticated, 403 non-admin, 200 admin with no secrets.
4. GET metrics with no attribution returns `status:"insufficient-data"` and omits `hitRate`/`averageReturnPct`.
5. POST validate is a no-write dry-run returning field-level violations.
6. POST apply with a stale `version` returns 409 and leaves the active known-good config unchanged.
7. POST apply with empty `reason`, bounds violation, or disabled flag is rejected (400/403).
8. POST rollback restores the previous known-good `paramSetId` and emits an audit tag; no historical rows change.
9. UI renders `select`, `slider`, numeric `input`, and `chart`; invalid input preserves the original value; `INSUFFICIENT DATA` renders when data is unattributed.
10. UI is read-only in Phase B and responsive at 375/768/1440 with no horizontal overflow.
11. **Plain statement**: with current schema there is no `paramSetId` on `RecommendationTracker`/`SwingSignal`, no per-version attribution, and no replay/holdout — **Phase B cannot demonstrate that a param change improved outcomes**. Any improvement claim requires separately approved attribution/evaluation.

---

## 11. Error Handling

| Scenario | Behavior | Log Level |
|----------|----------|-----------|
| Unauthenticated / non-admin | 401 / 403; no data | `warn` |
| Zod / bounds / invariant violation | 400 with field violations; no write | `warn` |
| Stale version / duplicate id | 409; keep known-good config | `warn` |
| Missing attribution / no evaluator / no samples | `INSUFFICIENT DATA`; omit metrics | `info` |
| `Secret.metadata` read failure | Safe default (`null`); UI read-only | `error` |
| Internal failure | Generic 502; full detail server-side only | `error` |
| Notification write needed | Reuse existing service; failure is non-blocking | `warn` |

---

## 12. Test Strategy

### Unit Tests (`lib/__tests__/decision-engine-tuning-*.test.ts`)

- [ ] `paramInventory` returns only approved keys; unknown keys disabled.
- [ ] `validateParamValue`/`validateParamSet`: NaN, Infinity, wrong type, out-of-range, `min>=max`, unknown/extra key, proposed bounds.
- [ ] `readTuningConfig` returns `null` on missing/invalid secret; never reads unknown secret names.
- [ ] `writeTuningConfig`: optimistic version conflict → reject; valid write → new version; rollback → previous known-good.
- [ ] `computePerformanceMetrics`: excludes `pending/running/skipped` and rows missing entry/target/current; Daily vs Swing separate; unattributed → `INSUFFICIENT DATA` with omitted metrics.
- [ ] `computeSensitivity`: no evaluator/samples → `INSUFFICIENT DATA`; no synthetic series.
- [ ] Audit tag emitted on propose/validate/apply/reject/rollback.
- [ ] No `paramSetId` assumption: test asserts current data cannot be attributed.

### Integration Tests (API routes)

- [ ] 401 unauthenticated; 403 non-admin on all five routes.
- [ ] GET config/metrics return approved shapes; invalid `scope` → 400.
- [ ] POST validate no write; POST apply stale version → 409; empty reason/bounds → 400; disabled flag → 403.
- [ ] POST rollback emits audit and leaves historical rows unchanged.

### E2E (`e2e/decision-engine-tuning.spec.ts` — authored by e2e stream only)

- [ ] Admin login → page renders `select`, `slider`, numeric `input`, `chart`.
- [ ] Insufficient-data state renders; inputs disabled in Phase B.
- [ ] Responsive 375px; 0 console errors.

**Verification commands (for implementer; not run in this checkpoint):** `npx tsc --noEmit`; `npm run test`; `npm run lint`; `npm run quickbuild`; targeted Playwright once DB available.

---

## 13. Performance Considerations

- Read-only, bounded queries; pagination on any list endpoint (max 100); indexed filters only; no N+1; `Promise.all` for independent reads.
- Metrics computed server-side over bounded windows; cache config reads briefly and invalidate on write; no live NSE fetch on page load.
- No new package; reuse installed charting.

---

## 14. Security Considerations

- Admin-only server-side guard on every route; Zod at trust boundary; no client Prisma; no secrets/PII in logs/output; no live message/recipient-ID queries.
- Feature flag default disabled; apply requires explicit human confirmation + reason + version check; rollback to known-good; audit every state change.
- No `.env*`, no production write/query/deploy, no package install, no schema change; parallel-stream files untouched.

---

## 15. Definition of Done

- [ ] Capability plan, this spec, and the implementation plan each human-approved (separate approvals; no auto-approve).
- [ ] All capability `OPEN QUESTIONS` that block the chosen phase resolved; unresolved items remain `PENDING APPROVAL`.
- [ ] All functions in §4 and files in §5 implemented per contract; no schema/package/env/prod change.
- [ ] Routes in §2/§7 working with auth + Zod; audit tags emitted.
- [ ] Unit + integration tests written and passing (`npm run test`).
- [ ] `npx tsc --noEmit` passes (0 new errors); `npm run lint` passes; `npm run quickbuild` passes.
- [ ] UI states (loading/empty/error/insufficient-data/data) implemented; four chosen control types present; responsive 375/768/1440; dark/light; 0 console errors.
- [ ] Notification history reused via `OutboundNotification`; no duplicate table; parallel-stream files untouched.
- [ ] Rollback verified; no historical rewrite; no improvement claim without attribution.
- [ ] Docs updated (AGENTS.md, CHANGELOG, TODO, Primer, agent-memory, Lessons, session memory).
- [ ] Live-verified on :3000 once DB available.
- **Not tested / not verified in this checkpoint** — this is a DRAFT spec only; no commands were run and no implementation exists.

---

## Appendix A — Carried `OPEN QUESTIONS` (all `PENDING APPROVAL`)

Inherited verbatim from `.agents/specs/50-decision-engine-tuning-capability.md` §OPEN QUESTIONS and **not answered here**: (1) exact param inventory + safe bounds; (2) Phase B minimum outputs; (3) performance/hit-rate/return definition; (4) attribution + evaluation (no `paramSetId`, no replay/holdout today); (5) later auto-tune objective/weights; (6) persistence `Secret.metadata` shape + flag + concurrency; (7) exact admin UX/route names/chart/data source; (8) notification gaps (user ID, type groups, scope); (9) rollout + recovery; (10) production verification permissions. Also `PROPOSED DEFAULT / PENDING APPROVAL`: metric definitions (§4D), invariant/bound values (§4B), audit tag names (§4E), route paths/shapes (§2/§7), and persistence metadata KV (§4C). `OPEN QUESTIONS` block implementation per `.agents/rules/spec-driven-development.md`.
