# Implementation Plan — Recommendation Lifecycle & Swing Surface (Spec 53)

> **Status:** APPROVED 2026-12-12 by user instruction. Spec: `.agents/specs/53-recommendation-lifecycle-swing-surface.md`.
> No schema/package/env/prod; no auto git; no nested subagents.

## Goal

Make Performance show current-day rows, retire prior-run picks, expire stale Daily trackers, and expose Swing signals read-only.

## Architecture

Existing `RecommendationTracker` stays the Daily ledger; `SwingSignal` is projected read-only for Swing. Promotion sweeps run inside the existing Daily/Swing services after the new symbol set is known. No new tables.

## Global Constraints

- Bounded queries, existing indexes, no N+1.
- Idempotent sweeps; only `active` rows transition.
- Preserve auth, Zod, logger, cache invalidation and response shapes.
- Do not touch Spec 52 route files or the Decision Engine files.
- Tests first; no test weakening except the intentionally changed next-day rule.

## Steps

1. **Write failing tests** `lib/__tests__/recommendationLifecycle.test.ts` for: includeToday default; swing scope mapping; promotion (absent closes, present stays, idempotent); expiry boundary; write-through + cache invalidation. Observe RED.
2. **Performance service** (`recommendationPerformanceService.ts`): add `includeToday` (default true) to `PerformanceQuery`; remove the date exclusion when true; add `scope` handling; map SwingSignal; add 90-day expiry sweep `TRACKER_MAX_AGE_DAYS`. Verify targeted tests.
3. **Route** (`performance/route.ts`): Zod `scope` enum + `includeToday` coercion; pass through. Verify route test.
4. **Daily promotion** (`dailyRecommendationService.ts`): after the run's symbols are known, close prior active trackers absent from it (idempotent). Verify targeted test.
5. **Swing promotion + write-through** (`swingRecommendationService.ts` `persistSwingTrackers`): close prior active swing trackers absent from the new set; write rows to Prisma; invalidate cache. Verify targeted test.
6. **UI** (`PerformanceTab.tsx`): scope `select`, badges `active|expired|closed|superseded`, empty/insufficient states. Verify component test if present, else `tsc`.
7. **Gates:** targeted Jest → `npx tsc --noEmit` → `npm run test` → `npm run lint` → `npm run quickbuild` (orchestrator runs full).
8. **Docs:** AGENTS/CHANGELOG/TODO/Primer/agent-memory/session/handoff.

## Test Strategy

Mock `db8` with `prisma8Mock`; assert query predicates and transitions; no production data. Route tests with mocked service. Component test for scope select/badges.

## Risks

- Changing the next-day rule is intentional (user-approved); update the old test with a comment.
- Promotion could close a still-valid position if the new run fails before persisting picks → close only after the run's stock set is persisted.
- Swing Prisma write-through adds ops (~20 rows/run) — acceptable, bounded.
- 90-day expiry is a proposed default; make it an exported constant.
- SwingSignal status vocabulary differs from tracker; map explicitly.

## Review Focus

Idempotency, no terminal-row rewrites, bounded writes, scope isolation, honest empty states.

## Handoff

After plan execution + full gates, docs update. Merge/deploy user-only.
