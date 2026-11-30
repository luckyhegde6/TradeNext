# Flow — 2026-11-30 Daily Recommendations all-HOLD audit

1. Branch `fix/recommendations-all-hold-ux` from `main`.
2. Read-only Prisma queries on latest runs + stock rows → run completed with 100 AI-analyzed but stock rows had null verdicts; outbox drained later (11538 rows) and API then showed BUY/SELL.
3. TDD: `DailyPicksTab.test.tsx` RED (missing notice) → implement amber notice + one-click HOLD expander + drop "after filters" line when no actionable picks → GREEN (2/2).
4. Headed Playwright with route mock confirmed notice text and HOLD expansion; screenshot `rec-picks-notice.png`.
5. Gates: tsc clean, Jest 128 suites / 1967 pass / 4 skip / 0 fail, lint 0 errors / 89 warnings, quickbuild 198/198.
6. Docs v3.62.0 + PR; merge/deploy user-controlled.
