# v3.62.0 — Daily Recommendations all-HOLD UX

Branch `fix/recommendations-all-hold-ux` from `main`. No DB writes performed; no schema/env/packages; no merge/deploy.

## RCA
Admin engine showed run `9b217d53` (30 Nov 08:51 IST) as `completed / 100 stocks / 100 AI-analyzed`, but public `/recommendations` showed `0 Buy / 100 Hold / Showing 0 of 0`. Read-only Prisma query: the run row had `aiProcessed=100`, while all 100 `DailyRecommendationStock` rows still carried `aiRecommendation=null, confidence=null, analysisMode=null, aiSuccess=false, tokens=0` (the pre-AI screener rows). `app/api/recommendations/route.ts` maps `null → "HOLD"` and `null → 50` confidence, so missing verdicts render as a legitimate all-HOLD day in the page and Telegram summary. Dev-server log later showed `Outbox drained on resync tick, synced=11538, failed=0` (07:10 UTC); after that the API served `32 BUY / 68 SELL` from Prisma. Root issue: per-instance SQLite mirror + 6h leader-gated outbox push means Prisma can be temporarily behind the worker's mirror; the UI had no honest state for that/all-HOLD runs.

## Fix
`app/components/recommendations/DailyPicksTab.tsx`: for runs with zero actionable BUY/SELL picks, render an amber `no-actionable-notice` ("No actionable BUY/SELL picks in this run", HOLD count, "View HOLDs (N)" one-click expand) and omit the misleading "showing 0 after filters" line. New `DailyPicksTab.test.tsx` pins both all-HOLD and normal cases; headed Playwright visual check with a mocked all-HOLD payload confirmed rendering and HOLD expansion.

## Verified
`npx tsc --noEmit` clean · Jest **128 suites / 1967 passed / 4 skipped / 0 failed** · `npm run lint` **0 errors / 89 warnings** · `npm run quickbuild` **198/198** · headed Playwright 2 passed (notice text + HOLD toggle; one pre-existing 404 console noise).

## Not done / risk
Need separate design/approval to (1) make AI results durable in Prisma without the 6h outbox lag (per-instance mirror/leader gap), and (2) stop mapping missing verdicts to a fabricated "HOLD" in the API contract. Until then a freshly completed run can briefly look like an all-HOLD day; the new notice makes that honest but does not fix the data lag. Lesson 181.
