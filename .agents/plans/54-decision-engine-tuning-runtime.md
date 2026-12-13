# Decision Engine Tuning Runtime + Analytics Implementation Plan

**Goal:** Make the approved tuning parameters actually drive Daily/Swing prediction runtime, scope Daily and Swing independently, and give the tuning page real Daily/Swing analytics (stat cards, line chart, drilldown, Swing prediction tables).

**Spec (approved 2026-12-13):** `.agents/specs/54-decision-engine-tuning-runtime-capability.md`
**Branch:** `feature/admin-tuning-analytics`

**Architecture:** `Secret.metadata` scoped KV (no schema v1) → in-memory runtime snapshot (TTL 60 s, fail-safe defaults) → pure consumers (`fallbackAnalysis`, `recommendationLevelEvaluator`) read the snapshot. Analytics are aggregate reads over `RecommendationTracker`, `RecommendationStatusHistory`, `DailyRecommendationRun`, `SwingSignal`, `SwingAnalysisJob`, served by two new admin routes. UI is the existing client expanded with scope tabs, cards, `LineChart`, drilldown and a Swing section.

**Tech Stack:** Next.js 16, TypeScript, Prisma 8 (`db8`), Zod, recharts, Jest.

**Global constraints:** admin auth + Zod on every route; no per-AI-call DB read; per-scope isolation; no schema/package/env/prod change; bounded queries (no full-table `.all()`); honest labels for aggregate/window attribution; existing tests must keep passing.

**Review Focus:** default behavior unchanged when the flag is off; no cross-scope clobber; pure functions stay pure; no N+1/full scans; analytics numbers reconcile with `/admin/recommendations/daily`.

---

## File map

| File | Responsibility |
|---|---|
| `lib/services/decision-engine-tuning/persistence.ts` | scoped KV, per-scope version, scoped rollback, legacy migration |
| `lib/services/decision-engine-tuning/runtimeConfig.ts` (new) | in-memory snapshot, TTL refresh, fail-safe getters |
| `lib/services/decision-engine-tuning/metrics.ts` | cards, series, drilldown aggregates |
| `lib/services/decision-engine-tuning/types.ts` | scoped config + analytics types |
| `lib/services/recommendationLevelEvaluator.ts` | optional `scope` on input; runtime direction defaults |
| `lib/services/ai/fallbackAnalysis.ts` | runtime min/max confidence; scope-aware entry points |
| `lib/services/ai/recommendation-agent.ts`, `lib/services/ai/swing-agent.ts` | pass scope at call sites |
| `app/api/admin/decision-engine-tuning/{config,analytics,drilldown,rollback}/route.ts` | scoped admin APIs |
| `app/components/decision-engine-tuning/DecisionEngineTuningClient.tsx` | scope tabs, cards, line chart, drilldown, Swing section, config presets |

---

## Tasks

### T1 — Scoped persistence (TDD)
1. Failing tests: daily apply does not change swing `version`/`currentParamSetId`; rollback only restores within its scope; legacy flat config migrates into both scopes without loss; concurrent apply in one scope still detects stale.
2. Implement `shapeVersion: 2` `{ scopes: { daily, swing } }`, per-scope `version`, legacy migration, scoped rollback.
3. Verify: targeted Jest; existing tuning tests green.

### T2 — Runtime snapshot
1. Failing tests: returns inventory defaults before load; TTL expiry triggers at most one refresh; DB error keeps defaults and logs once; unknown key returns default; scopes are isolated.
2. Implement `runtimeConfig.ts` (`getRuntimeParam(key, scope)` synchronous, `refreshRuntimeSnapshot(scope)` deduped, `__resetRuntimeConfigForTests`).
3. Wire `refreshRuntimeSnapshot` after successful apply/rollback in the route; no other write path.
4. Verify: targeted Jest.

### T3 — Runtime consumers
1. Failing tests: `evaluateRecommendationLevels` without `scope` is byte-identical to today; with `scope` it uses tuned target/stop; fallback confidence respects tuned min/max; tuned values never cross scopes.
2. Add `scope?: TuningScope` to `LevelEvaluationInput`; a `getDirectionDefaults(direction, scope?)` helper; thread `min/max` into `inferDailyDirection`/`inferSwingDirection`; pass scope from the daily and swing agents (and only there).
3. Verify: full `recommendationLevelEvaluator` + `fallbackAnalysis` suites.

### T4 — Analytics backend
1. Failing route/service tests with mocked `db8`: cards reconcile with the admin stats (daily runs/active/target/stop; swing jobs/active/target/stop/expired); series is IST-day bucketed and bounded; swing series is labeled cohort; drilldown filters by status/date and paginates.
2. Implement `getScopeCards`, `getSeries(scope, days)`, `getDrilldown(...)`; use aggregates/groupBy or bounded selects (`createdAt >= from`, cap 20 000 rows with a `shortcut:` comment).
3. New routes `GET /analytics?scope=&days=` and `GET /drilldown?scope=&status=&from=&to=&limit=&offset=` with admin auth + Zod; keep `/metrics` compatible.
4. Verify: route tests, `tsc`.

### T5 — Tuning UI
1. Component tests (where the harness allows): scope tabs render both scopes; cards show real numbers or `INSUFFICIENT DATA`; chart renders only with data; drilldown opens on card/point click; config preset dropdown (`current|default|baseline|custom`) drives slider/input; Swing section shows top predictions, frequent stop symbols and the full table from `/api/recommendations/performance?scope=swing`.
2. Implement in `DecisionEngineTuningClient.tsx` (split subcomponents under `app/components/decision-engine-tuning/` if it grows past ~250 lines).
3. Keep loading/error/empty per panel; keyboard reachable; dark mode.
4. Verify: targeted component Jest, Playwright headed check on local dev.

### T6 — Gates
- `npx tsc --noEmit`
- targeted Jest, then full `npm run test`
- `npm run lint`
- `npm run quickbuild`
- Record observed results; do not claim unrun gates.

## Self-review
- Every approved capability item maps to T1–T5.
- No TBD: scoped KV v1, no schema, flag stays off, stale data badged (separate repair).
- Defaults unchanged when the flag is off (T3 test pins it).
