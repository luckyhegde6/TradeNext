# Capability Plan (SRS) — Decision Engine Tuning Runtime + Analytics

> **Status:** DRAFT 2026-12-13 — awaiting human approval. Builds on Spec 50 (approved Phase B, read-only). The user has now chosen **B: full runtime tuning** and asked for the Daily + Swing analytics surface described below. No source change yet.
> Produced by `product-capability` (via the brainstorming design conversation). Spec/plan to follow after approval.
> **Do not invent product truth.** Verified repo facts, user choices and my proposals are kept separate. No schema/package/env/production change is approved here.

## CAPABILITY

An admin operator can see **Daily Recommendations and Swing** prediction performance on one tuning surface: four headline stat cards per scope, a time-series line chart, click-through drilldown, and the full prediction list (including Swing top predictions, the symbols that most often hit their stop loss, target-hit / stop-hit / in-progress states and every recorded detail). The operator can also change approved prediction parameters at runtime within approved bounds; the change is scoped (Daily or Swing), versioned, auditable and reversible, and the running prediction pipelines read the active snapshot with fail-safe defaults. A tuning value that is stored but inert is a failure of this capability.

## User-requested direction (not invented product truth)

- User chose **B (full runtime tuning)** on 2026-12-13, not read-only analytics.
- The tuning page should carry the same headline figures as `/admin/recommendations/daily` (`Total Runs`, `Active Trackers`, `Target Achieved`, `Stop Loss Hit`) plus equivalent Swing figures.
- The tuning page should surface the data behind `/recommendations` → Performance (the full table), with a Daily/Swing scope like the existing Performance tab.
- The "Swing page" is an **admin** surface with a tuning scope similar to Daily Recommendations; it lists top predictions, which stop-losses showed up frequently, target hit / stop-loss hit / in-progress statuses, current status and all details.
- Tunable config **dropdowns** on the tuning page and the Swing surface.
- A **line chart** and a **drilldown** for analysis.

## Current repo findings (verified 2026-12-13)

### Tuning module (Spec 50, Phase B)

- `app/admin/decision-engine-tuning/page.tsx` → `app/components/decision-engine-tuning/DecisionEngineTuningClient.tsx`.
- APIs: `app/api/admin/decision-engine-tuning/{config,metrics,validate,apply,rollback}/route.ts`.
- Services: `lib/services/decision-engine-tuning/{types,persistence,paramInventory,metrics,http,bounds}.ts`.
- `paramInventory.ts` is a 4-entry allow-list of real exported constants: `FALLBACK_MIN_CONFIDENCE` (40), `FALLBACK_MAX_CONFIDENCE` (65), `DIRECTION_DEFAULT_TARGET_PCT` (10), `DIRECTION_DEFAULT_STOP_LOSS_PCT` (5).
- `persistence.ts` stores one KV row in `Secret.metadata` (`decision_engine_tuning`) with optimistic versioning under `forUpdate`. **No scope key**: a Daily apply can supersede the Swing active set. `rollbackTuningConfig` ignores scope.
- Feature flag `DECISION_ENGINE_TUNING_ENABLED` (env, default off). Production shows Version 0, param set `none`, flag `disabled`.
- `metrics.ts` computes one aggregate (hit rate + average return) by loading **all** `RecommendationTracker` or `SwingSignal` rows (`.all()`, no bound). It returns `insufficient-data` for a `paramSetId` because no per-row attribution exists.
- The client renders a **single-value BarChart**, not a line chart, and has no drilldown.

### Runtime consumers (currently inert)

- `lib/services/ai/fallbackAnalysis.ts` reads `FALLBACK_MIN_CONFIDENCE`/`FALLBACK_MAX_CONFIDENCE` internally and `DIRECTION_DEFAULTS` via `evaluateRecommendationLevels`.
- `lib/services/recommendationLevelEvaluator.ts` reads `DIRECTION_DEFAULTS` internally; `evaluateRecommendationLevels` is a **pure** function called by the daily agent, swing agent, services and scripts.
- No production code outside the tuning module calls `readTuningConfig()` (grep verified). Persisted values currently change nothing.

### Daily stats source (user's four numbers)

- `GET /api/admin/recommendations` (`app/api/admin/recommendations/route.ts:21-56`): `DailyRecommendationRun.count()`, active/tracking `RecommendationTracker.count()`, `RecommendationTracker.groupBy(status)`.
- Rendered on `app/admin/recommendations/daily/page.tsx:391-410`.
- Production measured 2026-12-13: **7.3 s** response, `totalRuns 100`, `activeTrackers 1783`, `active 1696`, `tracking 87`, `target_achieved 143`, `stop_loss_hit 216`, stale since 2026-12-10.

### Swing sources

- `SwingAnalysisJob` (runs), `SwingSignal` (status, targetPrice, stopLoss, currentPrice, returnPercent, confidence, analysisMode, families/screeners in payload) — same status spellings as Daily (`target_achieved`, `stop_loss_hit`, `expired`, `active`, `tracking`).
- No admin Swing aggregate API exists. `/api/recommendations/performance?scope=swing` already serves the detailed list (public, Zod-validated, 15-min cache, SQLite fallback; `lib/services/recommendationPerformanceService.ts:519`). The Performance tab on `/recommendations` shows 2,142 rows with a Daily/Swing scope selector.

### Data available for the line chart

- Daily: `RecommendationStatusHistory` (dated status transitions) and `DailyRecommendationRun.runDate` + counters.
- Swing: `SwingSignal.postedAt/createdAt` + current status only; there is **no Swing status-history table**, and `returnPercent` is latest-only.
- Existing tuning metrics has no series and no per-version attribution.

### Related schema facts

- `RecommendationTracker`, `DailyRecommendationRun`, `DailyRecommendationStock`, `SwingSignal`, `SwingAnalysisJob`, `RecommendationStatusHistory`, `AuditLog`, `Secret` exist in `prisma/contract.prisma`.
- No `Decision*`/tuning table exists; config lives in `Secret.metadata` JSON.
- Missing composites noted by the schema review: `[status, createdAt]` on `SwingSignal`/`RecommendationTracker`, `[newStatus, createdAt]` on `RecommendationStatusHistory`.

### Live audit evidence (production, admin session)

- `/admin/decision-engine-tuning` loads; Daily metrics 359 samples, 39.83% hit rate, 1.70% average return.
- `/admin/recommendations/daily` renders the four cards after the slow stats call.
- `/recommendations` Performance tab renders 2,142 rows with Daily/Swing scope.
- Telegram deliveries API returns `deliveries: [], total: 0` (separate workstream; not in this feature).
- Netlify function logs: no errors in the window; many multi-second handler durations (18.9 s, 5.6 s, 5.4 s…), full instrumentation boot per cold instance.

## CONSTRAINTS

1. Admin only: server-side `auth()` + `role==='admin'`, `runtime="nodejs"`, Zod at every trust boundary, no client Prisma, safe errors, no secrets/PII in logs or output.
2. Runtime reads must not add a DB op per AI call. The resolved snapshot is in-memory per instance, refreshed at most once per TTL (proposed 60 s), fail-safe to hard-coded defaults on any error. `ensureRuntimeSnapshot(scope)` is awaited only at pipeline entrypoints (daily run start, swing run start) and tuning API reads; `instrumentation.ts` may prime it but is not required. On DB-down at cold start, defaults apply and exactly one `warn` per TTL is logged. Admin apply/rollback refreshes the local snapshot immediately; other instances converge within the TTL.
3. Keep `evaluateRecommendationLevels` and the fallback functions pure: they read a module-level snapshot, never the DB.
4. Per-scope parameter sets: Daily and Swing must not overwrite each other. Shared parameter keys may hold different values per scope; the Daily pipeline reads the Daily set and the Swing pipeline the Swing set.
5. No silent behavior change. Runtime tuning is gated by the existing flag; every apply/rollback is audited with admin id, scope, `paramSetId`, before/after values, reason and version; rollback restores a known-good set as a new version.
6. No schema, package, env or production change without explicit permission. No migration, backfill or historical rewrite in this checkpoint.
7. Analytics must be honest: every number traces to a query; no synthetic series; Swing cohort-by-date is labeled as such (current status of signals posted that day), never as daily transitions; time-window attribution is labeled approximate.
8. No production writes from the agent. Admin-only code paths perform applies; the agent never applies a production tuning change.
9. Reuse existing surfaces: `/api/admin/recommendations` stats, `/api/recommendations/performance` (scope=daily|swing), `recharts`, the Spec 51 panel/loading patterns, and the existing tuning APIs. No new dependency.
10. Performance: no full-table `.all()` scans in request paths. Use aggregate/groupBy/raw aggregate SQL, bounded ranges and the existing caches; the page loads panels independently, so one slow panel does not blank the page.

## IMPLEMENTATION CONTRACT

### Actors

- Admin operator inspecting and adjusting Daily/Swing prediction parameters.
- Daily Recommendations pipeline (scheduled + admin runs) and Swing pipeline (scheduled + manual).
- Performance evaluators (`checkRecommendationPerformance`, `checkSwingPerformance`).
- Runtime consumers: `fallbackAnalysis.ts`, `recommendationLevelEvaluator.ts` (via their callers).

### Surfaces (existing vs proposed)

- **Existing:** `/admin/decision-engine-tuning`, the five tuning APIs, `/admin/recommendations/daily`, `/api/admin/recommendations`, `/recommendations` Performance tab, `/api/recommendations/performance`.
- **Proposed:** extended Swing scope on `/admin/decision-engine-tuning` (tabs Daily | Swing) with stat cards, line chart, drilldown, config panel, version-history dropdown and the Swing prediction sections. A dedicated `/admin/swing` route may redirect or alias to the Swing scope; default is one page.
- **Proposed APIs** (Zod + admin auth): `GET .../analytics?scope=&days=` (cards + series), `GET .../drilldown?scope=&status=&from=&to=&limit=&offset=`, and the existing `config/metrics/validate/apply/rollback` extended per scope. Detailed tables reuse `/api/recommendations/performance`.

### States

- Tuning config: `empty` → `active` → `superseded`; rollback creates a new `active` set. Feature flag `disabled` keeps controls read-only.
- Runtime snapshot: `defaults` | `loaded` | `stale` (returned while a refresh runs) | `error` (falls back to defaults, never throws).
- Analytics: `loading` | `ok` | `insufficient-data` | `error` (with retry), per panel independently.

### Interfaces (draft; not implemented)

```ts
interface RuntimeTuningSnapshot {
  scope: "daily" | "swing";
  paramSetId: string | null;
  version: number;
  values: Record<string, number>;
  loadedAt: number;
  source: "db" | "defaults";
}

// Synchronous, pure-read accessors used by fallback/evaluator code.
function getRuntimeParam(key: string, scope: "daily" | "swing"): number;

interface StatusCard { key: string; label: string; value: number; }
interface SeriesPoint { date: string; runs?: number; active?: number; targetHit?: number; stopHit?: number; expired?: number; hitRate?: number; avgReturnPct?: number; }
interface AnalyticsResponse {
  scope: "daily" | "swing";
  cards: StatusCard[];
  series: SeriesPoint[];
  seriesKind: "daily-transitions" | "swing-cohort";
  attribution: "aggregate" | "window-approximate";
  window?: { paramSetId: string; from: string; to: string | null };
  status: "ok" | "insufficient-data";
  reason?: string;
}
interface DrilldownRow { id: string; symbol: string; status: string; entryPrice: number | null; currentPrice: number | null; targetPrice: number | null; stopLoss: number | null; returnPercent: number | null; confidence: number | null; analysisMode: string | null; lastCheckedAt: string | null; createdAt: string; }
```

**Runtime resolution (my call):** `LevelEvaluationInput` gains an optional `scope?: "daily" | "swing"`. The daily agent and `calculateFallbackRecommendation` pass `"daily"`; the swing agent and `calculateFallbackSwingAnalysis` pass `"swing"`; scripts and any caller that omits it get the static defaults. No ambient/global context (a shared serverless instance must never leak Daily values into a Swing job).

### Data model implications

- **v1 (recommended, no schema):** scope-keyed KV in the existing `Secret.metadata` (`{ shapeVersion: 2, scopes: { daily, swing } }`), each scope with its own `version` and `currentParamSetId` so a Daily apply cannot 409 an open Swing form. Migration of the existing single-scope shape: copy the active values into every scope the params affect (both when shared); never discard. Superseded param sets are pruned beyond the newest 50 on write (history is human-applied, so growth is bounded anyway). Attribution is by active window (approximate) and labeled.
- **Optional (schema permission required):** a `DecisionTuningVersion` table and/or `paramSetId` columns on run/tracker/signal rows for exact per-version attribution. Not in v1.
- Daily series reads `RecommendationStatusHistory` + `DailyRecommendationRun`; Swing series reads `SwingSignal` grouped by posted date. No historical-return snapshots exist, so the chart plots counts/hit rate, and average return only where a stored value exists.

### Security / policy

- Admin auth on every tuning route; no chat IDs, message bodies or secrets in the tuning surface.
- No `.env*` reads. No production query/write/migration/deploy in this checkpoint.
- Runtime snapshot values are numbers only, validated against the inventory bounds before use; an unknown key returns the default.

### Observability

- Show per scope: current value, default, bounds, unit, source, `paramSetId`, version, last changed, author, reason, flag state, snapshot source/age, sample counts, statuses, attribution label and data freshness.
- Chart has an accessible table fallback; drilldown is keyboard reachable; empty/error/insufficient states are explicit.

## APPROACHES

- **A. Read-only analytics** — rejected by the user on 2026-12-13.
- **B. Full runtime tuning** — chosen by the user.
- **C. A now, B later** — rejected by the user.
- **Runtime delivery:** (1) in-memory snapshot + TTL + fail-safe defaults, synchronous read by pure functions (**recommended**); (2) await a DB read per call (rejected: ops and latency everywhere); (3) env-var only (rejected: not runtime tunable).
- **Persistence:** (1) scope-keyed KV, no schema (**recommended v1**); (2) new version table for durable attribution (only with explicit schema permission).

## NON-GOALS

- Auto-tune / AI-driven automatic parameter optimization.
- Per-user or per-symbol tuning.
- New AI models, prompts or providers.
- Telegram delivery-log fixes (separate workstream from the audit).
- Historical rewrite or backfill of past recommendations.
- Schema, package, env or production changes without explicit permission.
- Synthetic chart series or un-attributed numeric claims.

## OPEN QUESTIONS

Each item states my proposal; approve or correct.

1. **Runtime parameter set:** v1 wires exactly the 4 verified allow-list params (`FALLBACK_MIN_CONFIDENCE`, `FALLBACK_MAX_CONFIDENCE`, `DIRECTION_DEFAULT_TARGET_PCT`, `DIRECTION_DEFAULT_STOP_LOSS_PCT`). Expanding the inventory requires a verified exported constant per param. Confirm.
2. **"Swing page" placement:** one page `/admin/decision-engine-tuning` with `Daily | Swing` tabs (deep-linkable `?scope=swing`), rather than a separate `/admin/swing` page. Confirm.
3. **Swing section content:** status cards (jobs, active, target hit, stop hit, expired, hit rate) + "Top predictions" (active, confidence/return desc) + "Most frequent stop-loss symbols" (grouped stop-hit count) + the full signals table (Performance columns + families/posted date) + the line chart. Confirm.
4. **Line chart:** Daily = per-day runs, active, target hits, stop hits, hit rate from history/run tables; Swing = per-posted-day cohort with current status counts, clearly labeled. Range 30/90 days with a metric selector. Confirm.
5. **Drilldown:** clicking a card or chart point filters the detailed table by scope + status + date window; rows link to `/company/[symbol]` and the existing run detail where applicable. Confirm.
6. **Config dropdowns:** parameter key dropdown (existing), plus a value preset dropdown (`current`, `default`, `baseline`, `custom`) feeding the slider/number input; scope selector above. Same panel on both tabs. Confirm.
7. **Per-scope values for shared params:** Daily and Swing each keep their own set; a shared key may differ per scope and each pipeline reads its own. Confirm (alternative: one global set).
8. **Attribution:** v1 uses approximate active-window attribution, clearly labeled; no per-row `paramSetId` (no schema). Confirm, or approve the optional `DecisionTuningVersion` table.
9. **Production enablement (RESOLVED 2026-12-13):** the user enabled `DECISION_ENGINE_TUNING_ENABLED=true` in the environment. The flag is read at call time, so the config API now reports `enabled`, Apply/Rollback become available, and the runtime snapshot consumes stored param sets (60 s TTL). A process restart/redeploy is required for the env change to take effect. No code change was needed.
10. **Swing history:** without a Swing status-history table the chart cannot show true daily transitions. Accept the cohort view, or approve a `SwingSignalStatusHistory` table as part of the optional schema?
11. **Stale performance data (yours to decide):** production trackers were last updated 2026-12-10, so every analytics number is faithfully stale. Should this plan include diagnosing/repairing the performance cron (larger plan), or only display the data with an explicit staleness badge and treat the repair as a separate bugfix? I propose the badge + separate repair, so the analytics feature stays shippable and honest.
12. **Schema bundle (yours to decide):** if you approve any migration, I'd bundle the optional pieces in one reviewable migration: `DecisionTuningVersion` (exact attribution), `SwingSignalStatusHistory` (true Swing series), and the four composite indexes (`SwingSignal[status, createdAt]`, `RecommendationTracker[status, createdAt]`, `RecommendationStatusHistory[newStatus, createdAt]`, `OutboundNotification[channel, createdAt]`). Otherwise v1 ships schema-free and accepts approximate attribution and cohort charts.

## HANDOFF

- After approval: `spec-driven-development` spec `.agents/specs/54-decision-engine-tuning-runtime.md` → `writing-plans` `.agents/plans/54-decision-engine-tuning-runtime.md` → implement → verify.
- Separate permissions still required: production env flag, any Prisma migration, any production data action.
- No nested subagents; no auto git; no schema/package/env/prod in this checkpoint.
