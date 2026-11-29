# Decisions & Reasoning — 2026-11-30 (Admin AI Agents + AI Monitoring UX audit)

Branch `fix/admin-ai-monitoring-defects` from `main@ad75661` (note: `2026-11-30-ad75661` was already used by the parallel AI-analysis fix session, so this session uses a phase name). User request: headed Playwright visual verification of AI Agents + AI Monitoring, note defects in TODO, then fix them.

## D1. Headed audit before editing
- *Context:* user explicitly asked for headed Playwright. No dev server was running on :3000.
- *Why:* visual evidence (screenshots + console/network) beats static code reading; a temporary spec (`e2e/_ai-audit-tmp.spec.ts`) logged in as admin, visited both pages, captured screenshots + console errors + 4xx responses at 1440×900 and 375px. Deleted before commit.
- *Impact:* confirmed 5 defects instead of guessing; screenshots in temp dir (not repo).

## D2. Root cause of the monitoring failure
- *Context:* 4× HTTP 404 on `/api/admin/decision/monitoring?type=stats|traces`; body text showed `<!DOCTYPE html>…` in the red error banner; stats/tabs never rendered.
- *Why:* decision engine + its API routes were removed in v3.45+, but `app/admin/utils/ai-monitoring/page.tsx` still awaited both endpoints inside one `Promise.all`; `res.text()` of a Next 404 is an HTML document, which was rendered verbatim.
- *Impact:* removed all decision fetches/state/types/tab/Clear button (dead code); sanitized error text to JSON `error`/`message` truncated to 200 chars or `Monitoring API unavailable (HTTP nnn)`.

## D3. Nav/breadcrumb prefix matches
- *Context:* `/admin/ai` showed Dashboard + AI Agents highlighted; `/admin/utils/ai-monitoring` breadcrumb said "Admin Utils".
- *Why:* `pathname.startsWith(item.href + "/")` matches `/admin` for every `/admin/*`, and `Object.entries(map)` iteration matched `/admin/utils` before the exact page entry.
- *Impact:* Dashboard uses exact match; both `getPageTitle()` helpers prefer exact then longest prefix.

## D4. Duplicate `<main>` landmark
- *Context:* Playwright strict-mode `locator('main')` resolved to 2 elements on admin pages.
- *Why:* root `app/layout.tsx` has `<main>`; admin layouts nested another. Invalid HTML / a11y defect.
- *Impact:* admin layout content wrappers changed to `<div>` (styling unchanged); verified `MAIN_LANDMARKS=1`.

## D5. Stale model copy
- *Context:* helper text claimed default `openrouter/free` while selector/env showed nvidia nemotron; Model Library named only 2 built-ins though `BUILTIN_MODELS` has 3.
- *Why:* hard-coded strings drifted from `getDefaultConfig()` and `BUILTIN_MODELS`.
- *Impact:* derived both from API config (`envModel`, `builtinModelIds`).

## D6. Loading flash on 30s auto-refresh
- *Context:* `fetchData()` set `loading=true` on every auto-refresh, flashing skeletons over existing data.
- *Why:* unnecessary layout shift (CLS) and lost context.
- *Impact:* `fetchData(silent = false)`; 30s interval calls `fetchData(true)`; manual Refresh uses the non-silent path.

## Deferred
- CLS ~0.10 ("needs-improvement") from skeleton→content remains (TODO.md). Requires reserved-height skeletons; non-blocking, separate perf pass. No dark-mode toggle exists in the app (pre-existing TODO item).

## Transparency
No schema/env/package change; no prod deploy/merge. Temp spec + screenshots kept outside the repo. Dev server was started for the audit and killed after verification (only the process I started).
