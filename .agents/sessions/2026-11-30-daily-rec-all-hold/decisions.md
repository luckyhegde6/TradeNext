# Decisions — 2026-11-30 Daily Recommendations all-HOLD audit

## D1. Diagnose with read-only DB queries before changing UI
- *Context:* admin engine showed a completed 100-stock run; public page/Telegram showed all HOLD.
- *Evidence:* latest run row `aiProcessed=100` but its 100 Prisma stock rows had null verdict/confidence/analysisMode/aiSuccess. Older runs had explicit verdicts. Dev log later: `Outbox drained on resync tick, synced=11538, failed=0`; API then served 32 BUY/68 SELL. No DB writes by the agent.
- *Decision:* treat the UI symptom as missing/delayed verdicts mapped to HOLD by the API, not as proof that AI produced 100 HOLDs.

## D2. Small UX fix only
- *Why:* making Prisma writes immediate (or stopping null→HOLD fabrication) needs a separate design/approval; user asked for analysis + UI/UX changes.
- *Impact:* `DailyPicksTab.tsx` no-actionable notice + one-click HOLD expander; TODO records the pending data-contract work.

## D3. Verify by test + headed Playwright with a mocked all-HOLD payload
- *Why:* live data recovered after the outbox drain, so the all-HOLD state was no longer reproducible on demand.
- *Impact:* `DailyPicksTab.test.tsx` (2 tests) + headed spec intercepted `/api/recommendations`; notice text and HOLD expansion both confirmed visually.
