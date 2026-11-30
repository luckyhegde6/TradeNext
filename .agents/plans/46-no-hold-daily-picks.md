# Spec 46 Implementation Plan

**Spec:** `.agents/specs/46-no-hold-daily-picks.md`

## Global constraints
No schema/env/packages; keep Swing untouched; daily picks are BUY/SELL only; provenance = `Prediction Targets` when AI verdict is replaced.

### Task 1 — Agent conversion (TDD)
- Files: `lib/services/ai/recommendation-agent.ts`, `lib/__tests__/recommendation-agent.test.ts`
- [ ] Failing test: AI returns HOLD → `analyzeStocks` result is BUY/SELL, `analysisMode="Prediction Targets"`, target/stop >0, error mentions HOLD.
- [ ] Implement: `analyzeBatch` maps HOLD → `calculateFallbackRecommendation` + prediction mode; prompt allows only BUY/SELL.
- [ ] Update two legacy tests that expected HOLD; run targeted → green.

### Task 2 — UI no-HOLD (TDD)
- Files: `app/components/recommendations/DailyPicksTab.tsx`, `app/recommendations/page.tsx`, `app/components/recommendations/__tests__/DailyPicksNoHold.test.tsx`
- [ ] Failing test: mixed BUY/SELL/HOLD list renders only 2 cards and no HOLD text/section.
- [ ] Implement: filter actionable = BUY|SELL; remove HOLD section + Hold summary card.
- [ ] Run targeted → green; headed Playwright with mocked payload (BUY/SELL/HOLD) → 0 HOLD mentions.

### Task 3 — Verify + docs + PR
- [ ] `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`.
- [ ] AGENTS/CHANGELOG/Primer/agent-memory/Lessons/TODO/session; commit + PR (merge/deploy user-controlled).
