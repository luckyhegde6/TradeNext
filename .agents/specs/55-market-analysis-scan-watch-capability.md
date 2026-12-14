# Capability Plan (SRS) — Market Analysis, Market Scan & Market Watch

> **Status:** DRAFT 2026-12-13 — awaiting human approval. Related: Spec 54 (Decision Engine Tuning runtime). Uses the NSE mover routes added on branch `feature/admin-tuning-analytics` (volume-gainers, price-band-hitters, 52-week-high).
> Produced by `product-capability` after the brainstorming conversation. Spec/plan follow only after approval.
> **Do not invent product truth.** Verified facts, user choices and my proposals are kept separate. No schema/package/env/production change is approved here.

## CAPABILITY

An admin can inspect and act on a three-times-a-day NSE market scan (09:30 / 12:30 / 15:30 IST on market days): each slot snapshots the top movers by category, computes prediction targets for every stock, and lets the admin tick rows, add them to manual recommendations and post them (public surface + Telegram). The market analysis page presents the same movers in a Google-Finance-style layout with a quote header, a deep link to NSE technical charting, and a real news-stories feed. Admins can publish "market watch" items with targets that appear on the dashboard.

## User-requested direction (not invented product truth)

- Admin panel that checks top-20 price gainers/losers, volume gainers (no volume losers), volatile stocks, at 09:30, 12:30 and 15:30 IST.
- Displays stocks and categories with calculated prediction targets; checkboxes + buttons to add to manual recommendations and post.
- **Post = both** (public surface and Telegram) — user choice 2026-12-13.
- Mover lists formatted like: Most active / Daily gainers / Daily losers, each row = symbol, company name, price, % change with up/down arrow.
- Display in the style of a Google Finance quote page (`NIFTY_50:INDEXNSE`).
- Technical charting: deep link to `https://charting.nseindia.in/?symbol=<SYMBOL>-EQ` in a new tab; **option A** chosen by the user (no control over indicator/timeframe).
- News stories section "from web sources and news partners" (the pasted example lists Livemint, ET, Business Today, Magzter, TradingView, Moneycontrol, NDTV Profit, ETCFO).
- Market watch section on the dashboard: items published from admin appear there with targets.
- Rows render as History-style cards that open a drilldown, otherwise a Performance-style table.

## Current repo findings (verified 2026-12-13)

### Market analysis surface

- `app/markets/analytics/page.tsx:18-32` renders `MarketAnalyticsTabs` with 14 sections, including **Most Active**, **Top Gainers**, **Top Losers** fed by `/api/nse/most-active|gainers|losers` (`app/components/MarketAnalyticsTabs.tsx:34-36`) and rendered by `app/components/analytics/{GainersTable,LosersTable,MostActiveTable}.tsx`.
- `app/analysis/page.tsx` is an older 6-tab wrapper; its `active` tab wrongly points at `/api/nse/deals` (`:9`).
- Company names: `lib/services/nseScripList.ts` has 2,570 `NseScrip` entries (`symbol`, `companyName`, `series`, `isin`, …) via `getNseScrip` (`:2610`).
- Quote header: `app/components/StockQuoteHeader.tsx` already renders a Google-Finance-style name/price/change header (used in `app/company/[ticker]/page.tsx:33`).
- Charts: chart.js + react-chartjs-2 (`HomeChart.tsx`, `NSEStockChart.tsx` with 1D–1Y timeframes), recharts in two places. No technical EMA chart.
- New NSE routes on this branch: `/api/nse/volume-gainers`, `/api/nse/price-band-hitters`, `/api/nse/52-week-high` (typed normalizers + tests).

### NSE technical charting (verified in Chrome DevTools)

- `charting.nseindia.in/?symbol=AXISBANK-EQ` accepts **only** `symbol`; indicator/timeframe live in its own localStorage (`tradingview.chartproperties`, `tradingview.chart.lastUsedTimeBasedResolution`).
- Response headers: `X-Frame-Options: DENY` and CSP `frame-ancestors 'self'` → cannot be embedded.
- Data comes from `/v1/charts/symbolHistoricalData?...&symbolType=Equity&chartType=I&timeInterval=60` with a rotating token (NSE-internal, not a stable integration).

### News

- `app/news/page.tsx` and `app/news/market/page.tsx` use `GET /api/news/market`: India = NSE corporate announcements (`:24`), Global = TradingView news-mediator (`:93-94`), cached in `MarketSnapshot` (`:225-226`).
- **No RSS or news-partner integration.** On failure the route returns **fabricated static headlines** (`:45-89`, `:134-202`) — a defect.

### Dashboard and market watch

- `app/page.tsx:57-191` widgets: marquee, home chart, corporate announcements, events feed, index corporate actions, quick links, community posts. Secondary grid `:85-150` is the natural slot for market watch.
- **No market-watch feature or model** (grep: 0 matches).
- `StockRecommendation` (`prisma/contract.prisma:1169`) already has `symbol`, `recommendation`, `targetPrice`, `profitRangeMin/Max`, `analysis`, `imageUrl`, `isActive`, `createdBy`, timestamps, with admin CRUD (`app/api/admin/stock-recommendations/route.ts`) and an `isActive` index. Its only consumer today is the authenticated user recommendations API (`app/api/user/recommendations/route.ts:14-18`), not the dashboard.

### Scan / prediction / scheduling building blocks

- Prediction path: `lib/services/decision/technical.ts` (SMA/EMA/RSI/ATR), `momentum20`/`volatility20` in `swingRecommendationService.ts:708-726`, then `calculateFallbackSwingAnalysis`/`calculateFallbackRecommendation` → `evaluateRecommendationLevels` (`recommendationLevelEvaluator.ts:100`).
- Cron: system jobs in `lib/services/recommendationCronService.ts:41-73`; daemon `lib/services/worker/cron-daemon.ts`; task switch `worker-service.ts:28` + `degradedTaskRegistry.ts:44` parity. `0 4,7,10 * * 1-5` UTC = the three requested IST slots.
- Market hours: `lib/market-hours.ts` (`isMarketOpen`, `getRecommendedTTL`), holidays in `lib/constants.ts`.
- Caching: `lib/nse-swr.ts`, `lib/market-cache.ts`, `lib/enhanced-cache.ts`.

## CONSTRAINTS

1. Admin-only scan/watch publishing: server `auth()` + `role==='admin'`, `runtime="nodejs"`, Zod at every trust boundary, no client Prisma, safe errors, no secrets/PII in logs.
2. NSE data stays server-side through `nseFetch`/`nseFetchSWR`; bounded concurrency, caching and retry/backoff. Never fan out 100 unbounded NSE calls per slot.
3. Predictions must reuse the existing prediction calculation (`Prediction Targets` provenance). No AI call is required; when indicator inputs are missing, render "unavailable" rather than inventing a target.
4. No schema, package, env or production change without explicit permission. The scan persistence choice may require a migration (see OPEN QUESTIONS).
5. Scheduled runs only on market days/windows; idempotent per slot (no duplicate snapshot for the same slot/date); a missed window is logged, no catch-up beyond the existing 15-minute rule.
6. Posting is explicit, confirmed and audited. Telegram goes through the outbound ledger; the public surface is written before/with the post; no double-post (idempotency key).
7. Charting is a deep link only. No iframe, no proxying, and the UI states that indicator/timeframe cannot be preset.
8. Market watch reuses existing storage if its fields suffice; only `isActive` items are public; no PII.
9. News must come from real sources. Fabricated fallback headlines are removed or clearly labeled. Any new feed source must respect terms and need no unapproved dependency.
10. Performance: independent panels (Spec 51 pattern), no full-table scans, bounded date ranges, existing caches.

## IMPLEMENTATION CONTRACT

### Actors

- Admin operator running the scan, selecting picks, publishing.
- Scheduled cron/worker executing the three slots.
- Public visitors reading the market analysis page and dashboard.
- Telegram subscribers receiving posted picks.

### Surfaces (existing vs proposed)

- **Existing:** `/markets/analytics`, `/news`, `/`, `/admin/recommendations`, `/admin/recommendations/daily`, `/api/nse/*`, `/api/admin/recommendations`, `/api/admin/stock-recommendations`, `/api/admin/telegram/broadcast`, `/api/news/market`, `/api/recommendations/performance`.
- **Proposed:** a Market Scan admin page (e.g. `/admin/market-scan`), its API; a Market Watch admin section (reusing `/admin/recommendations` if StockRecommendation is chosen); a dashboard market-watch widget; an Overview section on `/markets/analytics`.

### States

- Scan slot: `scheduled` → `running` → `ok` | `partial` | `failed`; items `pending-selection` → `selected` → `added` → `posted`.
- Posting: `confirm-required` → `posting` → `posted` | `failed` (retryable; idempotent).
- Market watch: `draft` (inactive) → `published` (active) → `archived`.
- Page panels: `loading` | `ok` | `empty` | `error` (retry), independently.

### Interfaces (draft; not implemented)

```ts
type ScanCategory = "most_active" | "gainers" | "losers" | "volume_gainers" | "price_band" | "week52_high" | "volatile";
interface ScanItem {
  symbol: string; companyName: string | null; category: ScanCategory;
  ltp: number | null; pChange: number | null;
  prediction: { targetPrice: number | null; stopLoss: number | null; confidence: number | null; analysisMode: "Prediction Targets"; available: boolean; reason?: string };
}
interface ScanSlot {
  id: string; slot: "09:30" | "12:30" | "15:30"; tradingDate: string;
  status: "ok" | "partial" | "failed"; createdAt: string; items: ScanItem[];
}
// Proposed routes (Zod + admin auth)
// GET  /api/admin/market-scan?date=&slot=
// POST /api/admin/market-scan { action: "run_now" | "add_to_recommendations" | "post", slotId?, symbols: string[], confirm?: true }
// GET  /api/market-watch            (public, active items only)
// Market watch admin CRUD: existing /api/admin/stock-recommendations
```

### Data model implications

- **Market watch (recommended, no schema):** reuse `StockRecommendation` (`isActive` = published, `targetPrice`/`profitRangeMin/Max` = targets) and add a dashboard widget reading active rows. No migration. v1 shows only existing fields (symbol, recommendation, target, analysis, published state); confidence, `analysisMode`, category/slot and expiry would need the optional schema.
- **Scan persistence:** preferred is two tables (`MarketScanSlot`, `MarketScanItem`) with `@@unique([tradingDate, slot])` and category indexes. A no-schema alternative would be JSON in `Secret.metadata` or the existing `MarketSnapshot` cache, but neither is designed for 3×100 rows/day and history. **Schema permission required.**
- **Posting:** writes to `StockRecommendation` (public/admin surface) and enqueues `OutboundNotification` (Telegram). No new notification table.
- **Scheduling:** one new system `CronJob` and one worker task type; update `degradedTaskRegistry` parity.
- Attribution of prediction values is by calculation time, not a parameter version.

### Builder-check resolutions (my calls)

- **Prediction basis:** scan targets use `calculateFallbackRecommendation` (daily BUY/SELL, never HOLD) with `analysisMode="Prediction Targets"`; no AI call.
- **Public Overview:** the market analysis page reads the existing public NSE routes (`/api/nse/*`) live; scan snapshots stay admin-only. No new public route for scan data.
- **Dedupe:** prediction and NSE history fetches run once per unique symbol; a symbol may still appear in several category lists.
- **Market watch v1:** existing `StockRecommendation` fields only.

### Security / policy

- Admin auth on scan and watch writes; public read only for active market-watch rows and existing public pages.
- No `.env*`; no production writes by the agent; no package installs.
- Telegram content is admin-authored and confirmed; message text is bounded and escaped.

### Observability

- Scan slot shows status, counts per category, prediction availability, duration, errors.
- Posting shows per-symbol outcome and the outbound notification id.
- Dashboard widget shows "published by admin" provenance and targets; empty state when nothing is published.

## Frontend design direction (`frontend-design` guidance)

Applied within TradeNext's existing visual language (Tailwind, slate/blue admin theme, light+dark), not as a new brand.

**Grounding:** subject = Indian equity market data for retail investors and an admin operator; primary job = read the market at a glance, then act on a stock. Audience reads numbers professionally, so density and legibility beat decoration.

**Design plan (tokens)**
- Color: reuse the app palette — slate-950/900 surfaces, slate-100 text, emerald for up, red for down, blue-600 for the single interactive accent. One accent only; no gradient washes.
- Type: the existing app family and scale; tabular numerals for prices and percentages; no all-caps eyebrow labels.
- Layout: quote header across the top (index name, level, change, sparkline), then a three-column mover band (Most active · Daily gainers · Daily losers), then the news rail; the admin scan page uses cards that expand to a Performance-style table. ASCII:

```
[ NIFTY 50  25,9xx.xx  +0.42%  intraday ▁▂▅▃ ]   [Open NSE chart ↗]
[ Most active         ] [ Daily gainers       ] [ Daily losers        ]
[ SYM  Name   ₹  %↑   ] [ SYM  Name   ₹  %↑   ] [ SYM  Name   ₹  %↓   ]
[ ...                 ] [ ...                 ] [ ...                 ]
[ News stories                                        ] [ Market watch ]
```

- Principles: the number is the hero; arrows and color encode direction, never decoration; every card opens a drilldown; one memorable element (the live mover band), everything else quiet; errors and empty states give direction, not mood.

**Review against the brief:** rejected the generic SaaS-card kit (identical rounded cards, soft shadows), gradient decoration, all-caps labels and the monospace data-label tell. Kept the app's real palette and density; the distinctive move is the live three-column mover band with drilldown, which is specific to a market reader.

**Floor:** responsive to 375px, keyboard focus visible, reduced motion respected, color never the only signal (arrow + sign), table has accessible headers.

## APPROACHES

- **Analysis page:** (1) add an Overview section/tab to the existing `/markets/analytics` (**recommended**, reuses tables/APIs and the existing quote header); (2) a new `/markets/overview` route (more churn, duplicate nav).
- **News:** (1) keep the existing NSE + TradingView source and remove fabricated fallbacks (**recommended first step**); (2) add RSS feeds from named outlets (no key, but feed terms/parsing); (3) paid news API (needs key/env). 
- **Market watch storage:** (1) reuse `StockRecommendation` (**recommended**, no schema); (2) new `MarketWatch` model.
- **Scan persistence:** (1) new snapshot tables (recommended); (2) no-schema JSON/cache (history and querying suffer).
- **Predictions:** (1) reuse the technical prediction path (**recommended**); (2) AI analysis per stock (costly, slow, not requested).

## NON-GOALS

- Trading, order placement or brokerage integration.
- Auto-posting without admin confirmation.
- Embedding or controlling NSE charting.
- Scraping news partners against their terms; no fabricated news.
- Auto-tune or changes to the daily/swing engine's own schedules.
- Schema/package/env/production changes without explicit permission.

## OPEN QUESTIONS

Each states my proposal; approve or correct.

1. **Page placement:** add an "Overview" section to `/markets/analytics` (my proposal) or a new market page?
2. **Categories and counts (RESOLVED 2026-12-13):** Most active, Daily gainers, Daily losers, Volume gainers, Upper-band hitters, 52-week high — top 20 each, deduped for prediction fetches. No Volatile category.
3. **News sources (RESOLVED 2026-12-13):** add RSS from Livemint, ET, Business Today and Moneycontrol, plus Google News, alongside the existing NSE announcements + TradingView feed; fabricated fallback headlines are removed. Feed URLs are verified live during implementation. No XML/RSS parser is installed today, so the spec uses a small tested RSS/Atom parser (no new package) unless a parser dependency is approved.
4. **Market watch storage (RESOLVED 2026-12-13):** reuse `StockRecommendation` with `isActive` as "published".
5. **Scan persistence (RESOLVED, migration approved 2026-12-13):** add `MarketScanSlot` + `MarketScanItem` and their indexes in one migration. The migration is created and applied locally/non-prod only; any production migration stays a separate explicit action.
6. **"Add to recommendations" (RESOLVED 2026-12-13):** write to `StockRecommendation` (manual picks).
7. **"Post = both" (RESOLVED 2026-12-13):** one confirmed action writes `StockRecommendation` + the market-watch dashboard widget + Today's Picks, and sends the Telegram broadcast.
8. **Prediction basis (RESOLVED 2026-12-13):** the daily technical fallback (`calculateFallbackRecommendation`, BUY/SELL never HOLD) with `analysisMode="Prediction Targets"`; no AI call. Losers publish `SELL` with a downside target and a stop above entry.
9. **Indicator data (RESOLVED, recommended fix accepted 2026-12-13):** dedupe movers to the unique symbol set (~100–150). Resolve 20-day bars through the existing backtest data chain (memory → `backtest_history` → `daily_prices` → NSE live, results cached 24h in the temp table) inside the scheduled worker, never in the HTTP request: bounded concurrency 3–5 and a hard per-slot fetch cap (e.g. 150), so the 12:30 and 15:30 slots reuse the 09:30 bars. Persist each item's `predictionStatus` as `ready` | `reduced` | `unavailable`; if bars are still missing, compute a clearly labeled **reduced** target from the live quote (day-range / 52-week-range volatility proxy) with capped confidence, and keep `unavailable` only when even the quote is missing. Never emit an unlabeled target. Optional pre-warm after close for the day's movers if fetch budget remains. No schema change for bars. Confirm this over the alternative (mark unavailable immediately).
10. **Scan history retention (my proposal):** keep the last 30 trading days of slots. Confirm.
11. **Run schedule source (my proposal):** a new system cron `0 4,7,10 * * 1-5` UTC plus a `market_scan` worker task, with degraded-registry parity. Confirm.
12. **Today's Picks write mechanics (needs an answer):** append the selected symbols to today's existing `DailyRecommendationRun` (dedupe by symbol), or create a separate manual run with `triggeredBy="admin_scan"` that Today's Picks also displays? I propose a separate manual run so AI provenance stays clean.

## HANDOFF

- After approval: `spec-driven-development` spec `.agents/specs/55-market-analysis-scan-watch.md` → `writing-plans` `.agents/plans/55-market-analysis-scan-watch.md` → implement in order: analysis page → market watch → scan panel/cron → verify.
- Separate permissions still required: any Prisma migration, any env key for news, any production action.
- No nested subagents; no auto git.
