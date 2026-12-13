# Market Analysis, Market Scan & Market Watch Implementation Plan

**Goal:** Deliver the approved Spec 55: a Google-Finance-style market overview (mover lists, quote header, NSE chart deep link, RSS news), an admin-published market-watch dashboard, and a 3×/day market-scan panel that predicts targets, lets the admin select rows, and posts them to `StockRecommendation` + market watch + Today's Picks + Telegram in one confirmed action.

**Spec (approved 2026-12-13):** `.agents/specs/55-market-analysis-scan-watch-capability.md`
**Branch:** `feature/admin-tuning-analytics`

**Architecture:** new NSE mover routes (done) feed one Overview section on `/markets/analytics`; RSS is parsed by a small server-side parser and merged into `/api/news/market`; market watch reuses `StockRecommendation` (`isActive` = published) plus a dashboard widget; the scan is a `market_scan` worker task on a `0 4,7,10 * * 1-5` UTC cron persisting `MarketScanSlot`/`MarketScanItem`, predicting via the backtest data chain + `calculateFallbackRecommendation`, and posting through existing admin paths.

**Tech Stack:** Next.js 16, TypeScript, Prisma 8 (`db8`), Zod, node-cron worker, recharts/chart.js, Jest, Playwright.

**Global constraints:** admin auth + Zod; server-side NSE only with caching/bounded concurrency; no fabricated targets or news; no iframe of NSE charting; idempotent scan slots; explicit confirmed posting with audit; no package installs; production migration/env actions are separate.

**Review Focus:** scan runs off-request and idempotently; prediction honesty (`ready|reduced|unavailable`); posting writes all three surfaces exactly once; RSS parsing is safe (no XXE/entity expansion, bounded size); market watch shows only published rows; no full-table scans.

---

## File map

| File | Responsibility |
|---|---|
| `app/markets/analytics/page.tsx`, `app/components/analytics/MarketOverview.tsx` (new) | quote header, mover band, chart deep link, news rail |
| `lib/services/news/rss.ts` (new), `app/api/news/market/route.ts` | RSS/Atom parse + merge, remove fabricated fallbacks |
| `app/page.tsx`, `app/components/MarketWatchWidget.tsx` (new) | dashboard market watch with targets |
| `app/admin/recommendations/page.tsx`, `app/api/admin/stock-recommendations/route.ts` | publish/edit market watch (Zod added) |
| `app/api/market-watch/route.ts` (new) | public active items |
| `prisma/contract.prisma` + local migration | `MarketScanSlot`, `MarketScanItem` (approved) |
| `lib/services/market-scan/{service,predictions,posting,types}.ts` (new) | scan, predict, post |
| `lib/services/recommendationCronService.ts`, `lib/services/worker/worker-service.ts`, `lib/services/worker/degradedTaskRegistry.ts` | cron + task wiring |
| `app/admin/market-scan/page.tsx`, `app/api/admin/market-scan/route.ts` (new) | admin scan UI + actions |
| tests under `lib/__tests__/` | per task |

---

## Tasks

### T1 — NSE mover routes (DONE on this branch)
- Volume gainers, price-band hitters, 52-week high routes + normalizers + 16 tests + OpenAPI + NSE skill. Gates observed: Jest 16/16, tsc clean, oxlint exit 0.

### T2 — RSS news (TDD)
1. Failing tests: parses RSS 2.0 and Atom fixtures, CDATA, entities, missing fields; rejects oversized payloads (>1 MB) and never expands entities; dedupes by link.
2. Implement `lib/services/news/rss.ts` (small, dependency-free), source list: Livemint, ET, Business Today, Moneycontrol, Google News (`news.google.com/rss/search?q=...&hl=en-IN&gl=IN&ceid=IN:en`).
3. Extend `/api/news/market` to merge sources with per-source timeout/cache; delete the fabricated fallback headlines.
4. Verify: targeted Jest; live feed URLs checked once and recorded (no production claim).

### T3 — Market Overview on `/markets/analytics`
1. Component tests: quote header renders index values; mover lists render symbol, company name (via `getNseScrip`), price, signed %, up/down arrow; chart link builds `charting.nseindia.in/?symbol=<SYMBOL>-<SERIES>` with `noopener noreferrer`; news items render and empty/error states are explicit.
2. Implement `MarketOverview.tsx` using `/api/nse/most-active|gainers|losers`, `StockQuoteHeader`-style index header, and the news API.
3. Verify: component Jest; Playwright headed on local dev.

### T4 — Market watch (dashboard + admin publishing, no schema)
1. Failing tests: public route returns only `isActive` rows with target; admin create/update validates with Zod; dashboard widget renders target and empty state.
2. Add `GET /api/market-watch` (active only, minimal fields), dashboard widget, and Zod validation on `/api/admin/stock-recommendations`.
3. Verify: route tests; headed check.

### T5 — Scan schema (APPROVED migration)
1. Add `MarketScanSlot` (`@@unique([tradingDate, slot])`, status, counts, timestamps) and `MarketScanItem` (slotId FK, symbol, category, ltp, pChange, prediction fields/status, selected/added/posted) with indexes.
2. `npx prisma contract emit`, local migration plan + apply on local Docker only; never production. Update generated artifacts as the repo requires.
3. Verify: `npx prisma db verify` locally; tsc.

### T6 — Scan + prediction service (TDD)
1. Failing tests (mocked NSE/backtest): deduped symbols; category rows capped at 20; losers produce SELL with stop above entry; prediction status `ready|reduced|unavailable`; backtest chain called with bounded concurrency; second slot reuses cached bars; idempotent slot (same date/slot not duplicated).
2. Implement `lib/services/market-scan/{service,predictions}.ts`; history via `backtestDataService`; cap fetches per slot; persist items.
3. Verify: targeted Jest.

### T7 — Cron + worker
1. Add system cron `Market Scan (System)` `0 4,7,10 * * 1-5` UTC and task type `market_scan` in the worker switch + degraded registry parity test.
2. Skip non-market days via existing market-hours/holiday helpers; no catch-up beyond 15 min; log missed slots.
3. Verify: cron/worker tests.

### T8 — Scan admin page + posting (TDD)
1. Failing tests: GET returns latest slots; POST Zod rejects unknown actions/symbols; `add_to_recommendations` writes active `StockRecommendation`; `post` writes all three surfaces once and enqueues Telegram (mock), returns per-symbol outcome; duplicate post is rejected.
2. Implement `/admin/market-scan` (category cards → Performance-style drilldown table, checkboxes, confirm dialog with reason) and `/api/admin/market-scan`.
3. Today's Picks: separate manual `DailyRecommendationRun` with `triggeredBy="admin_scan"` (my approved-by-default proposal from OQ 12), `analysisMode="Prediction Targets"`.
4. Verify: targeted Jest; tsc; lint.

### T9 — Gates
- `npx tsc --noEmit`, full `npm run test`, `npm run lint`, `npm run quickbuild`; record observed results.

### T10 — Visual explainer with screenshots (e2e)
1. Start local DB + dev server; log in as admin with Playwright.
2. Walk each page/action (analysis Overview, market watch, scan cards → drilldown → select → post; tuning Daily/Swing cards, chart, drilldown, config presets) and capture a screenshot per step.
3. Build `docs/explainers/spec54-55-implementation.html` (self-contained, dark/light, images under `docs/explainers/images/`) with numbered steps, what each action does, and the screenshot inline.
4. Verify all image references resolve; clean up dev server and artifacts.

## Self-review
- Every approved user decision maps to T2–T8 (Post=both T8, SELL losers T6, six categories T6, migration T5, RSS T2, chart deep link T3).
- No TBD: RSS parser without a package; market watch reuses `StockRecommendation`; scan persists in the two approved tables.
- Production migration, env keys and deployment remain separate actions.
