# Execution Flow — 2026-11-30 admin AI UX audit & fixes

## 1. Symptom / request
User: "check in the AI Agents and AI monitoring if everything is working as expected, use the playwright headed mode and verify visually and note any error or defect then add it to TODOs and work on them."

## 2. Defects found (headed, admin@tradenext6.app, Chromium 1440×900 + 375px)
1. `/admin/utils/ai-monitoring` — 4× HTTP 404 on removed `/api/admin/decision/monitoring`; `Promise.all` rejected; no stats/tabs; red banner rendered a raw Next 404 HTML document.
2. `/admin/ai` — Dashboard and AI Agents both highlighted in admin sidebar.
3. `/admin/utils/ai-monitoring` — breadcrumb title "Admin Utils" instead of "AI Monitoring".
4. `/admin/ai` — "Default: openrouter/free" contradicted selected/env model; Model Library listed 2 built-ins instead of 3.
5. Both admin layouts nested a second `<main>` landmark under root `<main>` (Playwright strict-mode failure; a11y).
6. 30s auto-refresh flashed skeletons over existing monitoring data (CLS ~0.10, deferred).

## 3. Code changed
| File | Change | Why |
|------|--------|-----|
| `app/admin/utils/ai-monitoring/page.tsx` | remove decision Engine types/component/state/fetches/tab/Clear button; sanitize error; silent auto-refresh | dead endpoints killed the whole page + raw HTML leak |
| `app/admin/layout.tsx` | exact-match Dashboard item; longest-prefix page title; content `<div>` instead of nested `<main>` | double highlight + a11y |
| `app/admin/utils/layout.tsx` | exact-first/longest-prefix breadcrumb; content `<div>` | wrong title + a11y |
| `app/admin/ai/page.tsx` | helper text from `config.envModel`; built-in list from `config.builtinModelIds` | stale hard-coded copy |
| `TODO.md` | audit section with all findings, fixes and deferred CLS | user request |
| Docs | AGENTS v3.62.0, CHANGELOG, versions-v3.62, Primer, agent-memory, Lessons 179, handoffs, session-todos, this session | mandatory documentation rule |

## 4. Verification (fresh evidence)
- **Headed Playwright BEFORE:** screenshots `warm-ai-monitoring-desktop.png` (raw HTML error banner), `warm-admin-ai-desktop.png` (double highlight); console errors + 4 HTTP 404s.
- **Headed Playwright AFTER:** monitoring renders stats + Breakdown/Recent Calls tabs, breadcrumb "AI Monitoring", `CONSOLE_ERRORS=[]`, `HTTP_4XX=[]`, `MAIN_LANDMARKS=1`, mobile overflow 0; AI Agents helper/built-in text correct; 2 passed.
- `npx tsc --noEmit` clean · `npm run test` **127 suites / 1965 passed / 4 skipped / 0 failed** · `npm run lint` **0 errors / 89 warnings** · `npm run quickbuild` **198/198** · `check-doc-sizes` OK.
- Pre-existing Jest/log noise (dev-check fixture scripts, SQLite teardown warnings) unchanged.

## 5. Verification matrix
| Check | Command | Result |
|-------|---------|--------|
| Visual before/after | `npx playwright test e2e/_ai-audit-tmp.spec.ts --project=chromium --headed` | screenshots + logs prove fix |
| Console/network | same spec listeners | 0 console errors, 0 HTTP 4xx after fix |
| A11y landmark | `page.locator('main').count()` | 1 |
| Types | `npx tsc --noEmit` | clean |
| Tests | `npm run test` | 0 failed |
| Lint | `npm run lint` | 0 errors |
| Build | `npm run quickbuild` | 198/198 |

## 6. Replay
1. Branch from `main@ad75661`, create session folder, write TODO audit section.
2. Start `npm run dev`; write temporary headed spec; capture screenshots + console/4xx.
3. Fix monitoring dead endpoint + error text + silent refresh; fix nav/breadcrumb exact matching; fix nested `<main>`; derive model copy from config.
4. Re-run headed spec; confirm evidence above; delete temp spec.
5. Stop dev server (PID from port 3000, only the one started here); run full gates.
6. Docs; commit; push; PR (merge/deploy user-controlled).
