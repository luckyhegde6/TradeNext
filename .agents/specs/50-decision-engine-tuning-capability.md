# Capability Plan (SRS) — Decision Engine Tuning

> **Status:** APPROVED 2026-12-12 — user replied `approved` after `Draft proposed defaults`; proposed defaults below are accepted for implementation. Chrome-only UI verification; Firefox/WebKit explicitly not needed. **Production schema/data changes remain out of scope**: no migration, no backfill, no historical rewrite, no direct production writes; `Secret.metadata` apply is an admin-only code path, not an agent action.
> Produced by `product-capability`. Spec: `.agents/specs/50-decision-engine-tuning.md`. Plan: `.agents/plans/50-decision-engine-tuning.md`.
> **Do not invent product truth.** Known user choices are separated from unresolved questions. No package/env changes.

## CAPABILITY

An admin operator can inspect every in-scope production **Daily Recommendations + Swing** prediction parameter, track performance by immutable parameter version, compare baseline vs candidate outcomes, inspect visual analytics + sensitivity, and manually adjust only approved parameters within safe bounds. Changes are versioned, auditable, reversible, and rollback-safe; prediction behavior changes only through approved configuration, never silently. The page also reuses existing `OutboundNotification` history to inspect relevant notifications without creating a duplicate notification table. **Full auto-tune is not enabled in this phase.**

## User-requested direction (not invented product truth)

- Separate admin **Decision Engine Tuning** page.
- Production **Daily + Swing**.
- Track parameters + adjust based on performance.
- **Phase B → C:** read-only analytics + sensitivity first, then runtime manual tuning; no full auto-tune in this phase.
- Analytics + sensitivity visualizations + easier analysis/tuning.
- Auto-tune preference for later: objective **hit rate + return**, safe bounds; **not approved** here.
- Notification history already exists; user requested notification-table verification/gaps, not automatically a new table.
- Other user choices recorded in `.agents/sessions/2026-12-11-72df774a/decision-engine-tuning-investigation.md`; no additional scope inferred.

## Current repo findings (verified in source; production data unchecked)

### Production Daily prediction path

- `lib/services/ai/recommendation-agent.ts`
  - `SYSTEM_PROMPT`
  - `BATCH_SIZE=20`, `CONCURRENCY=3`, `RETRY_MAX=2`, `RETRY_BASE_DELAY_MS=1500`, `MAX_RETRY_DELAY_MS=8000`, `BATCH_TIMEOUT_MS=300000`
  - `evaluateRecommendationLevels`
  - `normalizeRecommendation`
  - `rankStockAnalysisResults`
  - confidence range 0–100; BUY/SELL Daily outputs per Spec 46; AI HOLD / invalid verdicts become `calculateFallbackRecommendation` + `Prediction Targets`
- `lib/services/ai/fallbackAnalysis.ts`
  - `FALLBACK_MIN_CONFIDENCE=40`, `FALLBACK_MAX_CONFIDENCE=65`
  - `inferDailyDirection`: `score = changePercent + momentum20 * 0.25`; BUY when `score >= 0`, otherwise SELL
  - confidence formula uses `min + min(abs(score)*2 + bonus(5), 25)`, clamped 40–65
  - `timeHorizon` uses `abs(changePercent) > 3` for short, otherwise medium
  - `calculateFallbackRecommendation`
  - `volatilityLevels`: `vol=clamp(volatility20 ?? 5, 2, 25)`; `targetPct=clamp(vol*0.015, 0.05, 0.15)`; `stopPct=clamp(vol*0.01, 0.03, 0.08)`
  - `ANALYSIS_MODE_PREDICTION="Prediction Targets"`, `ANALYSIS_MODE_AI="AI Targets"`
- `lib/services/recommendationLevelEvaluator.ts`
  - `DIRECTION_DEFAULTS`: BUY/SELL `targetPct=0.1`, `stopLossPct=0.05`; HOLD `0.05/0.05` legacy; BUY/SELL direction invariants
  - `MIN_LEVEL_MULTIPLIER=0.3`, `MAX_LEVEL_MULTIPLIER=3`
  - `evaluateRecommendationLevels`
- `lib/services/dailyRecommendationService.ts` persistence + `checkRecommendationPerformance`.
- `DailyRecommendationStock`, `RecommendationTracker`, `RecommendationStatusHistory`, `RecommendationArchive`, `RecommendationPerformance` data exists; no `paramSetId` verified.

### Production Swing prediction path

- `lib/services/ai/swing-agent.ts`
  - `SYSTEM_PROMPT_SWING`
  - `BATCH_SIZE=5`, `CONCURRENCY=3`, retry settings
  - `clampEntry`: LONG `[0.95p,1.02p]`; SHORT `[0.98p,1.05p]`
  - `evaluateRecommendationLevels`
  - `LONG` / `SHORT` / `OBSERVE`
  - `confidence`, `momentumScore`, target/stop, `timeHorizon`
- `lib/services/ai/fallbackAnalysis.ts`
  - `inferSwingDirection`: `changePercent > 1.5 && momentum20 > 5 → LONG`; `changePercent < -1.5 && momentum20 < -5 → SHORT`; otherwise OBSERVE
  - confidence `min(momentum20,25)`, `min(abs(momentum20),25)`, `min(abs(changePercent)*2 + abs(momentum20)*0.5, 12)`; `distanceFrom20dHigh > 10 → -10`; clamped 40–65
  - `calculateFallbackSwingAnalysis`
- `lib/services/swingRecommendationService.ts`, `SWING_TOP_N=20`, screener ranking + momentum indicators; `checkSwingPerformance`.
- `SwingSignal` data incl. `analysis`,`indicators`,`momentumScore`,`families`,`screenerNames`,`confidence`,`targetPrice`,`stopLoss`,`currentPrice`,`returnPercent`,`status`,`analysisMode`; no `paramSetId` verified.
- `SWING_TOP_N` is a selection bound, **not yet confirmed** as a user-requested tunable prediction parameter.

### Notification table (already implemented)

- `OutboundNotification` → `outbound_notifications`.
- Required `message`; `notificationType`; `channel`; `createdAt`; `sentAt`; recipient + status fields; `id`; optional `deliveredAt`,`title`,`messagePreview`,`error`,`attemptCount`,`lastAttemptAt`,`source`,`triggeredBy`,`batchId`,`parentId`,`metadata`,`cancelledAt`,`cancelledBy`,`chatId`,`recipientType`,`recipientId`,`updatedAt`.
- `recipientType`,`recipientId`,`chatId`,`metadata.subscriberUserId` cover recipients where known; **no canonical `userId`**; numeric `User.id` is stored as `recipientId` string when known; chat/subscriber/broadcast fallbacks exist.
- `recordOutboundNotification`; `recordOutboundNotifications`; SQLite + outbox + Prisma `upsert`; admin retry/cancel; filters `channel`,`status`,`notificationType`,`source`,`chatId`,`search`,`from`,`to`,`limit`,`offset`.
- Admin `/admin/utils/notifications`; `GET/PATCH /api/admin/notifications`.
- Existing Daily `daily_recommendations`,`daily_recommendations_ai_unavailable`; Swing `swing_recommendations`; alert + admin + telegram types.
- No duplicate `DecisionEngineNotification` / telegram-only table required.
- `app/admin/telegram/deliveries` is audit-log based, separate from `OutboundNotification`.
- Confidence formatting observation (raw floats in `recommendationBroadcast`) is separate from notification-table scope.

## CONSTRAINTS

### Fixed policy + invariants

1. Admin only; server-side admin `auth()` + `role==='admin'`; `export const runtime="nodejs"`; Zod validation at trust boundaries; no client Prisma; no unvalidated inputs; safe errors; no secrets/PII in logs or output.
2. Scope only human-approved **Daily + Swing** params. No silent numeric changes; no prompt-only disguise; no changes to screener universe, model/provider secrets, trading safety, DB migration, production data, package installs, env vars, or production writes.
3. Every param: `name`, `current`, `baseline`, `owner`, `unit`, `source`, `affects`, `version`, `safe min/max`, `default`, `step` if known, `evaluation`, `rollback`; unknown values remain `OPEN`, never guessed.
4. `safe min/max` must be explicitly approved; unbounded params cannot be adjusted. Validation rejects NaN, infinity, wrong type, out-of-range, stale version, duplicate id, unknown key, extra key. Concurrency/lost-update prevention + atomic config version update required if persisted.
5. Immutable `paramSetId` for every pick/run; version created before evaluation; baseline + candidate use same stocks/date range/conditions; candidate evaluation can't rewrite history. `Prediction Targets` vs `AI Targets`, BUY/SELL + Swing LONG/SHORT/OBSERVE + OBSERVE exclusion + fallback + `analysisMode` remain intact.
6. Hit rate + return definitions, evaluation window, pending/stale/open exclusion, target-vs-stop precedence, drawdown/max loss, per-stock vs per-pick weighting, Daily horizon + Swing status horizon, baseline + out-of-sample holdout, minimum sample, confidence intervals, attribution for mixed AI/fallback/prediction runs, and cost/slippage policy must be explicitly approved before numeric claims.
7. No `paramSetId`, schema/mirror/sink changes, migrations, backfills, historical rewrites, backtests, auto-tune, or production config changes without explicit permission.
8. Existing `Secret` reuse only after actual `Secret.metadata` shape + serialization + concurrency + audit + redaction + rollback inspection. No `.env*`; no package changes. Feature flag + rollout + rollback + recovery names/defaults are required before enablement. Unknown secrets are never read or printed.
9. Audit every proposal/apply/reject/rollback with admin id, `paramSetId`, before/after bounded values, reason, timestamp, validation result; no recursive history.
10. Failure/recovery: invalid config doesn't start a run; run records `paramSetId` + validation/error; cache clear scope; per-run snapshot; restart reload; previous known-good restore; rollback doesn't rewrite past evaluations. Don't reuse stale in-memory values.

### Requested rendering + interaction `[not implemented; details still open]`

- **`select`** chooses param set / param key / Daily vs Swing / baseline vs candidate / chart metric; options come only from approved server-provided param inventory, not hardcoded invented keys.
- **`slider`** adjusts numeric `value` between approved `min`,`max`,`step`; **numeric `input`** edits exact value + keyboard + invalid state; both share one Zod-validated value, sync safely, preserve original on invalid, prevent out-of-range submit, rely on server revalidation, and don't silently clamp/truncate. Unknown `min`,`max`,`step`,unit,default,current,baseline leave control disabled + `INSUFFICIENT DATA`, not guessed.
- **`chart`** visualizes verified **performance + sensitivity** output; data only from server evaluation; `INSUFFICIENT DATA` when no samples / no evaluator / no attribution; no synthetic series; current + baseline + candidate + sensitivity + unit + source + `paramSetId` + sample + staleness + accessible summary + keyboard/table fallback. Existing charting can be reused only after verification; no package change.
- **Config + tuning** share immutable `paramSetId`, version checks, audit, dry-run + shadow + rollback + human confirmation + reason; no Phase C apply until Phase B evaluation + approved safe bounds + approved params. No `chart` itself mutates config. No client-side business logic or schema assumptions.

### Architecture preference (not approved policy)

- **Phase B → C confirmed by user.** Phase B read-only analytics + sensitivity on historical data first; then Phase C runtime manual tuning. In repo findings Phase B was recommended first; no conflict on phase order remains. All other product truth + implementation gates remain open.
- Prefer `Secret.metadata` KV for runtime params in Phase C **only after verification**; no schema change; runtime key `decision_engine_tuning` is proposed, not approved.
- Reuse existing `OutboundNotification`, `CronJob`, `WorkerTask`, audit logging, admin components, `recharts`, and `evaluateRecommendationLevels`; don't duplicate notification tracking or invent analytics infrastructure. No new abstractions until repeated need.
- Proposed page name `/admin/decision-engine-tuning`; exact route + API shapes TBD in spec. No claim it exists today.

## IMPLEMENTATION CONTRACT

### Actors

- Admin operator evaluating production prediction behavior.
- Daily Recommendations scheduled + admin runs.
- Swing scheduled + manual runs.
- Recommendation performance + swing performance evaluation jobs.
- Telegram / other outbound notification consumers (no timing/type change in this phase).

### Surfaces (proposed until approved; known existing surfaces identified separately)

- Admin page `/admin/decision-engine-tuning` `[proposed]`.
- Admin APIs `[names/shapes TBD; Zod + admin auth required]` for parameter metadata, `paramSetId`, metrics, version history, evaluation, sensitivity, manual update, rollback. **No API route exists or is created in this checkpoint.**
- **Existing** `GET /api/admin/notifications`, `PATCH /api/admin/notifications`, `/admin/utils/notifications`; query `channel=telegram` for telegram-only history.
- **Existing** `GET /api/admin/ai/config` for AI provider config; not to reuse for numeric prediction params without verification. No env mutation.
- **Existing** admin recommendations + swing + performance surfaces read-only reference; no schedule change.
- No new cron/worker in Phase C unless evaluation explicitly approved; evaluation reuses `checkRecommendationPerformance` + `checkSwingPerformance`, but attribution gaps must first be resolved.

### States + transitions

- `draft` paramSet → `validated` → `baseline-captured` → `candidate` → `evaluating` → `approved` | `rejected`; `approved` → `active`; `active` → `superseded`; any `candidate|approved|active` → `rollback-requested` → `rolled-back`; `invalid` / `stale` / `insufficient-data` / `evaluation-failed`. Exact names need approval.
- Manual update requires optimistic version check; invalid update leaves currently active known-good config unchanged.
- No automatic `suggested → applied` transition in this phase. **Full auto-tune later would require `suggested → shadow → approved/auto-apply` + rollback + holdout + safe bounds + objective + approval.**
- Prediction pipeline reads one immutable snapshot per run; subsequent edits affect later runs only. OBSERVE/failed/fallback outputs retain accurate `analysisMode`; no invented targets.

### Interfaces / inputs / outputs (shape drafts; not implemented)

```ts
type DecisionParam = {
  key: string;             // existing exported constant/prompt location
  label: string;
  current: number;
  baseline: number;
  min: number;             // required; no unbounded adjustment
  max: number;             // required
  step?: number;           // only if product requires
  unit: string;
  direction?: "higher" | "lower" | "mixed"; // only if evaluated
  affects: Array<"daily" | "swing">;
  source: string;
  evidence?: string;
};

type ParamSet = {
  id: string;
  version: number;
  createdByAdminId: number;
  createdAt: string;
  status: string;
  values: Record<string, number>;
  baselineId?: string;
  changeReason: string;
};

type EvaluationMetrics = {
  paramSetId: string;
  sampleCount: number;
  hitRate?: number;        // omitted unless defined + attributed
  averageReturnPct?: number; // omitted unless defined + attributed
  // exact additional metrics + units require approval
};
```

Inputs/outputs remain `TBD`; no route contract is invented. Unknown values are `OPEN`, not defaults.

### Data model implications

- **Reuse** `RecommendationTracker`, `DailyRecommendationStock`, `RecommendationStatusHistory`, `RecommendationPerformance`, `SwingSignal`, `Secret`, `AuditLog`, `OutboundNotification` only after verifying exact shapes + consumers.
- Runtime `Secret.metadata` can persist current `paramSetId` + `values` + version **only if** no schema change + concurrency + rollback + serialization verified. But currently configured prediction constants don't read it.
- **Currently absent + schema permission required** for durable `paramSetId`, param-version snapshots, per-pick attribution, param history, evaluation metrics, sensitivity results, or canonical notification `userId`. SQLite mirror + push sinks + contract/schema + migrations + snapshots + rollback would need explicit scope.
- **Conditional no-schema notification enhancement:** `userId = recipientId` alias only when `recipientType='user'` and `recipientId` numeric; `userId=null` otherwise; `notificationCategory` `daily|swing|alert|admin|other`, but only if product approves and mapping accuracy + tests are required. Existing outputs needn't change.
- **Conditional schema notification enhancement:** strict `userId` FK + backfill + index + SQLite/mirror + admin filters requires explicit schema permission + evidence; don't assume `recipientId` numeric or FK-compatible. No schema in this checkpoint.

### Security / policy constraints

- No `.env*`, secrets, credentials, PII in source/logs/docs; recipient IDs/message contents must not be exposed unnecessarily. Admin notification view already can show message; Decision Engine analytics shouldn't add PII.
- No production query/write, migration, deploy, env, package, schema, commit, push, PR, merge. No nested subagents; no auto git.
- Production params require explicit permission; safe rollback + known-good + evaluation before any enablement. Preserve validation/security/error handling; no test weakening.

### Observability + operator requirements

- Show current value, baseline, candidate, bounds, unit, source, `paramSetId`, `version`, last changed, author, change reason, eval status, `sampleCount`, hit rate + return + intervals only when correctly attributed, baseline + holdout comparison, sensitivity + data freshness + `analysisMode`, evaluation errors, stale `nextRun`, worker health, notification delivery status + type + recipient scope + timestamps.
- Sensitivity visualization requires a real evaluator + historical/replayed data + holdout + safe bounds; no synthetic claims. If insufficient data, render `INSUFFICIENT DATA`, not fake charts.
- Audit + notification reuse; no duplicate notification table; no secrets. Admin can restore known-good `paramSetId`; no silent fallback.

## NON-GOALS

- Spec16 Laya + Jev / provider-agnostic choice/score/noul engine; different target.
- Full auto-tune / AI-based auto-tune apply in this phase; only record later preference unless separately approved.
- Changing prediction formulas, prompts, screener selection, model/provider, daily/swing schedule, catch-up, telegram content/timing, notification type taxonomy, or historical records.
- No duplicate notification table; no canonical `userId` FK without permission; no schema or migration; no production data changes; no package/env; no claims current production schedule or performance drift.
- No confidence formatting fix or other scheduler work in this feature checkpoint.

## OPEN QUESTIONS

Resolved by user-approved proposed defaults 2026-12-12. Retained as the auditable decision record; each item states the accepted answer/scope. Production schema/data changes are **not** approved; direct production writes are not performed by the agent.

1. **Exact param inventory:** which hardcoded Daily + Swing parameters are user-approved tunables, excluding pipeline/retry/output-only params? Confirm each key + source + unit + effect + current + baseline + safe `min`,`max`,`step` + default; which repo-listed params remain read-only?
2. **Phase B minimum outputs:** `[Phase B→C order answered]` confirm which currently recorded hit rate + return + currently hardcoded params + sensitivity scenarios ship first; which require replay + per-version attribution deferred to Phase C; render `INSUFFICIENT DATA`, not synthetic output. `Phase B` must remain read-only + schema-free unless separately approved.
3. **Performance definition:** precisely define `hitRate`, `return`, horizon, terminal-status inclusion, target-vs-stop precedence, `returnPercent`, `PnL`, realized vs unrealized, per-stock vs per-pick aggregation, weighting, Daily + Swing formulas, timezone/date cutoff, `Prediction Targets` + `AI Targets`, fallback inclusion/exclusion. What counts `hit`, `miss`, `expired`, `stopped`, `targetAchieved`, `stopLossHit`, `OBSERVE`, insufficient data?
4. **Attribution + evaluation:** which `paramSetId` + version snapshot + run linkage is allowed? Can schema/mirror/sinks/backfill change? Or use offline replay / holdout evaluation on historical rows with sensitivity only, accepting currently active params can't attribute historical results? Baseline + candidate selection; minimum sample; out-of-sample holdout; evaluation window; preventing p-hacking + cherry-picking; noisy results; multiple-comparison correction; confidence intervals; backtest fidelity.
5. **Auto-tune follow-up:** for later full auto-tune, objective `hitRate + return` weights; risk-adjusted return vs gross; constraints + safe bounds; what must improve; which params auto-tune; allowed frequency; shadow testing; human approval; automatic apply; rollback triggers; maximum change per cycle; kill switch; immutable holdout; preventing repeated reuse of holdout; noise; overfitting.
6. **Persistence:** confirm `Secret.name='decision_engine_tuning'` `metadata` actual shape + existing readers/writers; feature flag name + `paramSetId`; serialization; concurrency; audit; backup + rollback; can create `Secret` row in production? explicit permission? Or require schema `DecisionEngineConfig`,`DecisionParamSet`,`DecisionEvaluation`?
7. **Admin UX:** `[control types requested by user]` separate **config + tuning page** with **`select`**, **`slider`**, numeric **`input`**, **`chart`**; user chooses which params + chart series + sensitivity vs performance `[exact choice open]`. `[Confirm]` exact page + API route names; filters; tables; chart type + interaction + data source; `select` targets + param + `paramSetId`; `slider` + `input` value + `min` + `max` + `step` + unit + safe bounds + synchronization + clamp + invalid-input policy; chart `x/y`, baseline + candidate + current + sensitivity range + result shape; dark/light + responsive + accessibility + keyboard + loading/error/empty/insufficient-data + `disabled`/`readOnly` states; numeric precision; admin permission; human confirmation + reason; dry-run + shadow + rollback. Requested rendering does **not** imply any specific param is tunable.
8. **Notification gaps:** canonical `userId` requirement vs documented `recipientId`; strict FK vs no-schema numeric alias + chat/subscriber/system handling; `userId=0/null`; which `notificationType`s need type-group `daily|swing|alert|admin|other`; `daily recommendation` + `swing` + `alert` + `admin recommendation` exact current type names; filter + column + export; include in-app + telegram + email + webhook + system or telegram-only; actual production rows query approval; required `userID` `message` `timestamp` `type`; message privacy/retention.
9. **Rollout + recovery:** environment `[no env changes allowed]`; feature flag `[name TBD]`; disabled default; staged admin-only rollout; version compatibility; restart behavior; cache invalidation; per-run snapshots; failed config recovery; stale version; duplicate submissions; crash mid-update; rollback test + backup; which `CronJob`,`WorkerTask`,`DailyRecommendation*`,`SwingSignal`,`Secret`, notification consumers must remain untouched; operational owner + monitoring.
10. **Production verification + permissions:** query actual `CronJob`,`WorkerTask`,`OutboundNotification`, performance rows + `Secret` metadata **without printing secrets/PII**; verify currently active `paramSetId`, scheduled `triggeredBy`, `notificationType`, timestamps + delivery status; test one known-good production-like run on disposable DB + evaluation + rollback; production checks need explicit read-only first, writes need separate approval; no deploy without user.

## HANDOFF

- `needs product clarification first`
- Next TradeNext lane only after all `OPEN QUESTIONS`, `CONSTRAINTS`, `IMPLEMENTATION CONTRACT`, `NON-GOALS`, human capability approval, separate schema/package/env/prod permissions as applicable: `spec-driven-development` `.agents/specs/50-decision-engine-tuning.md` → `writing-plans` `.agents/plans/50-decision-engine-tuning.md` → implement → verify → `docs-workflow` / `docs-updater`.
- No nested subagents; no `experimental.subagent_depth`; no auto git; no schema/package/env/prod.
- **Notification table:** no duplicate; conditional no-schema verification vs schema-required changes are separated above. Strict `userId`, type groups, and extra filters are not approved.
- **This checkpoint:** capability DRAFT created only; no spec/plan, source/test change, runtime verification, production query, schema, package, env, or production action.
