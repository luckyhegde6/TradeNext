# v3.62.0 — Admin AI Agents + AI Monitoring UX fixes (headed Playwright audit)

Branch `fix/admin-ai-monitoring-defects` from `main@ad75661`. User request: headed Playwright visual check of `/admin/ai` + `/admin/utils/ai-monitoring`, record defects in `TODO.md`, then fix them. No schema/migration/env/package change; no merge/deploy.

## RCA / defects (visual evidence: screenshots + network/console)
1. **AI Monitoring unusable:** `app/admin/utils/ai-monitoring/page.tsx` still fetched `/api/admin/decision/monitoring` (stats + traces) in the same `Promise.all` as the AI endpoints. Those routes were removed with the Decision Engine (v3.45+). Both 404'd → `Promise.all` rejected → stats/calls/tabs never rendered; `throw new Error(await res.text())` put the raw Next 404 HTML document into the red error banner (verified: 4× 404, console errors, giant HTML text).
2. **Double-highlighted sidebar:** admin layout's `pathname.startsWith(item.href + "/")` matched `/admin` for every `/admin/*` route → Dashboard + AI Agents both blue on `/admin/ai`.
3. **Wrong breadcrumb:** utils layout `getPageTitle()` iterated `/admin/utils` before `/admin/utils/ai-monitoring`, so the breadcrumb said "Admin Utils".
4. **Stale model copy:** "Default: openrouter/free" contradicted the selected/env model (`nvidia/nemotron-3-ultra-550b-a55b:free`); Model Library named 2 built-ins although `BUILTIN_MODELS` has 3.
5. **Duplicate `<main>` landmark:** root layout provides `<main>`; both admin layouts nested another — Playwright `locator('main')` strict-mode violation / a11y defect.
6. **Loading flash:** the 30s auto-refresh called `setLoading(true)`, flashing skeletons over existing data (Web Vitals CLS ~0.10, deferred in TODO).

## Fix
- monitoring page: remove all decision types/component/state/fetches/tab/Clear button; sanitize error text (JSON `error`/`message`, ≤200 chars, else `Monitoring API unavailable (HTTP nnn)`); `fetchData(silent=false)` so only manual refresh shows skeletons.
- admin layouts: exact match for Dashboard, exact-then-longest-prefix page titles, content wrappers `<div>` (single main landmark).
- `/admin/ai`: helper + built-in list derived from `config.envModel` / `config.builtinModelIds`.
- `TODO.md`: audit section with before/after status; CLS deferred.

## Verified (fresh)
Headed Chromium: before = raw HTML error banner + 4× 404 + console errors; after = stats + Breakdown/Recent Calls tabs, correct breadcrumb, `CONSOLE_ERRORS=[]`, `HTTP_4XX=[]`, `MAIN_LANDMARKS=1`, 375px overflow 0, 2 passed. `npx tsc --noEmit` clean · `npm run test` **127 suites / 1965 passed / 4 skipped / 0 failed** · `npm run lint` **0 errors / 89 warnings** · `npm run quickbuild` **198/198** · `check-doc-sizes` OK. Lesson 179.

## Not done
CLS ~0.10 needs reserved-height skeletons (separate perf pass); no dark-mode toggle exists in the app (pre-existing TODO). Merge/deploy user-controlled.
