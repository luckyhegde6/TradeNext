# Spec Document — 53. Recommendation Lifecycle & Swing Performance Surface

> **Status:** APPROVED 2026-12-12 by explicit user instruction ("fix … Performance/Swing lifecycle changes (same-day visibility, run promotion, expiry, swing read surface)"). Defaults below are the orchestrator's proposals made explicitly; no silent product truth. No schema/package/env/prod change.
> **Related:** Spec 50 (tuning), Spec 52 (auth hardening). Existing models only; no migration.

## 1. Overview

Make the existing recommendation performance ledger reflect the full lifecycle instead of a single long-lived tracker per symbol:
- **same-day visibility** in Performance;
- **run promotion** of prior picks when a new Daily or Swing run starts;
- **expiry** of stale active trackers;
- a **Swing read surface** backed by existing `SwingSignal` rows.
**Why:** the Performance tab showed 2082 rows stuck `Tracking` for ~90 days, Swing did not appear after refresh, and prior picks were never retired. This is a behavior fix on existing data models.

## 2. Routes

| Method | Path | Change |
|---|---|---|
| GET | `/api/recommendations/performance` | add `scope=daily|swing` (default `daily`), `includeToday` (default `true`) |
| GET | existing admin recommendation/performance routes | unchanged |

No new page route: the Swing surface is a scope selector inside the existing Performance tab.

## 3. Database Schema

`n/a` — no model/migration. Reuse `RecommendationTracker`, `SwingSignal`, `RecommendationStatusHistory`, `RecommendationArchive`. New status strings only: `closed`, `expired`, `superseded`.

## 4. Functions

- `lib/services/recommendationPerformanceService.ts`
  - remove the `createdAt < todayStart` exclusion when `includeToday` is true (default);
  - `scope="swing"` reads `SwingSignal` and maps to `PerformanceListItem` (`id,symbol,status,category="swing",entryPrice=price,currentPrice,targetPrice,stopLoss,returnPercent,daysTracked,aiRecommendation=analysis.action,confidence,reasoning=analysis.reasoning,lastCheckedAt,createdAt=postedAt,analysisMode`);
  - expiry sweep: active Daily trackers older than `TRACKER_MAX_AGE_DAYS = 90` → `expired` (bounded; reason in `RecommendationStatusHistory` if cheap, otherwise `lastCheckedAt`).
- `lib/services/dailyRecommendationService.ts`
  - after today's pick symbols are known, prior active trackers **not in today's set** → `closed` (terminal) with `lastCheckedAt=now`; trackers still picked stay active and update in place.
- `lib/services/swingRecommendationService.ts` `persistSwingTrackers`
  - prior active Swing trackers not in the new swing symbol set → `closed`;
  - write new/updated swing trackers through to Prisma (not mirror-only) so Performance sees them immediately, and invalidate the performance cache.
- `app/api/recommendations/performance/route.ts`: Zod `scope` enum, `includeToday` boolean coercion.
- `app/components/recommendations/PerformanceTab.tsx`: scope `select` (`Daily trackers` / `Swing signals`), badges for `active`, `expired`, `closed`, `superseded`; `analysisMode` already rendered.

## 5. Files

`lib/services/recommendationPerformanceService.ts`, `lib/services/dailyRecommendationService.ts`,
`lib/services/swingRecommendationService.ts`, `app/api/recommendations/performance/route.ts`,
`app/components/recommendations/PerformanceTab.tsx`, `lib/__tests__/recommendationLifecycle.test.ts` (new),
extend existing performance/swing tests. No other file.

## 6. Dependencies

None new. Reuse `db8`, existing tracker/signal services, `invalidateRecommendationsCache`.

## 7. API Contract

`GET /api/recommendations/performance?scope=daily|swing&includeToday=true|false`
- 200 `{ success:true, items, total, columns }` (existing shape).
- Invalid `scope`/`includeToday` → 400 `{ success:false, error:"Invalid query parameters" }`.
- `scope=swing` items are read-only `SwingSignal` projections; no writes.

## 8. UI/UX

Scope `select`; loading skeleton, error + retry, empty state per scope, insufficient-data (`Swing signals unavailable` when none); responsive 375/768/1440; dark/light; labelled controls; no live NSE assertion.

## 9. Rules & Guardrails

- No schema/migration/package/env/prod; no historical rewrite; bounded queries (max 200 page, 5000 sort bound).
- Run promotion is idempotent: a second sweep marks nothing twice.
- Only active rows transition; terminal rows are untouched.
- Preserve admin auth, Zod, `logger`, cache invalidation and existing response shape.
- Do not touch Spec 52 files or active streams' files.

## 10. Expected Behavior

1. A tracker created today appears in Performance when `includeToday=true` (default).
2. Starting a new Daily run closes prior active trackers whose symbols are absent; still-picked symbols stay active.
3. Starting a new Swing run closes prior active swing trackers absent from the new set and makes new ones visible without waiting for the 6h mirror push.
4. Active Daily trackers older than 90 days become `expired`.
5. `scope=swing` returns SwingSignal rows with honest fields and no writes.
6. No improvement claim is made; metrics remain aggregate.

## 11. Error Handling

DB unavailable → existing safe fallback/null behavior; invalid params → 400; internal → safe 500 with server-side detail.

## 12. Test Strategy

- Unit: includeToday filter; swing mapping + exclusions; promotion closes only absent symbols and is idempotent; expiry age boundary; mirror/Prisma write-through + cache invalidation.
- Route: invalid scope/includeToday → 400; valid passes to service.
- Component: scope select + badges + empty state.
- E2E Chrome-only (optional): Performance scope selector renders; existing admin spec style; no live NSE.

## 13. Performance

Bounded queries + existing indexes (`status`, `createdAt`, `symbol`); no N+1; one bounded sweep per run; cache invalidation after writes.

## 14. Security

Admin/user pages keep existing auth; no new input reaches raw SQL; no PII/secrets; no production writes from tests.

## 15. Definition of Done

- [ ] Functions + files above implemented; existing tests updated only where the behavior intentionally changed.
- [ ] Targeted tests RED→GREEN; `npx tsc --noEmit`; `npm run test`; `npm run lint`; `npm run quickbuild`.
- [ ] Performance tab renders both scopes; docs updated; no schema/package/env/prod; no auto git.
- [ ] Not tested production data.
