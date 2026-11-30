# v3.62.0 — Daily Recommendations are BUY/SELL only (spec/plan 46)

Branch `fix/daily-no-hold-picks` from `main`. User rejected an explanatory "all-HOLD" notice (PR #174 closed) and required actionable BUY/SELL picks instead.

## RCA / change
- Historic daily stock rows carried explicit `HOLD` verdicts; `recommendation-agent` mapped any non-BUY/SELL (AI HOLD, invalid, missing) to HOLD with `success:true`, so HOLDs were persisted, exported, broadcast and shown in Today's Picks.
- Prompt now requires BUY or SELL only. `analyzeBatch` replaces any HOLD with `calculateFallbackRecommendation` (directional target/stop) and labels it `Prediction Targets`, with an audit error string; all downstream consumers see actionable picks.
- Today's Picks filters to BUY|SELL and removes the HOLD section + Hold summary card. History/Performance/Swing untouched.

## Verified
TDD red→green for agent conversion (42/42 in suite) and UI (no-HOLD component test); headed Playwright with mocked BUY/SELL/HOLD payload → 2 cards, 0 HOLD mentions. `npx tsc --noEmit` clean · Jest 128 suites / 1967 pass / 4 skip / 0 fail · lint 0 errors · quickbuild 198/198. No schema/env/packages; no merge/deploy. Lesson 182.
