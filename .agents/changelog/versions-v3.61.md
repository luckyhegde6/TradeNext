# v3.61.0 — Prod crash/timeout + OTP login + AI 429 + pooled-TCP readiness

Branch `feature/spec43-44-auth-otp-perf` (from `main@8e1be88`).

## What changed
- **Auth (`lib/auth-db-timeout.ts`, `lib/auth.ts`):** post-auth DB writes (`jwt()` session row, `events.signIn()` audit log) bounded to 2.5 s via `withAuthDbTimeout`. The OTP branch already bypasses the DB in `authorize()`; the callbacks reintroduced unbounded writes that hung to Netlify's 30 s gateway and killed login. On timeout: warn + continue.
- **Startup crash (`instrumentation.ts`):** `startCronDaemon().then(...)` had no `.catch()` — a Prisma/Accelerate `fetch failed` became an unhandled rejection and crashed the function ("An unknown error has occurred"), producing the 502/504 cascade. Now caught/non-fatal; intelligence-cache warm is backgrounded (`void ... .catch()`).
- **Spec 43 leftover (`lib/services/swingPerformanceService.ts`):** `evaluateSwingSignalStatus` normalizes `LONG→BUY`, `SHORT→SELL`, `OBSERVE→HOLD` before direction-aware target/stop comparison.
- **AI 429 (`lib/services/ai/llm-provider.ts`):** `isQuotaExhausted()` now only treats account-wide signals (`free-models-per-day` / 402 credits) as exhaustion. A provider-specific 429 ("temporarily rate-limited upstream") no longer skips `modelFallbackChain()`.
- **Pooled-TCP readiness (`lib/prisma.ts`):** production `DATABASE_URL` is authoritative; `postgresql://` takes the `PrismaPg`/`pg.Pool` branch, removing the failing Accelerate HTTP fetch. `DATABASE_REMOTE` is a fallback only when `DATABASE_URL` is absent. Netlify env swap + deploy still pending.

## Evidence
- Prod Netlify CLI logs: `Unable to connect to the Accelerate API ... network or DNS issue`; repeated `Duration: 30000 ms`; `Runtime.UnhandledPromiseRejection: TypeError: fetch failed` from Prisma 7.10.1 `getConnectionInfo`.
- Netlify MCP env check: `DATABASE_URL`, `ACCELERATE_URL`, `DATABASE_REMOTE`, `ADMIN_OTP`, `AUTH_SECRET`, `NEXTAUTH_URL` present in production context. Prisma Remote: DB `db_cmikwbg4q06d33nfjnpxjio09` status `ready`. MCP SQL check / connection-string creation require sponsor approval in Prisma Console; both requests expired before approval.
- Browser trace: `/` and `/api/recommendations` returned 502/504 at ~30 s.

## Gates
`npx tsc --noEmit` clean · targeted Jest 12 suites / 272 pass · 57/57 AI-quota tests · `npm run quickbuild` 198/198 · doc-size gate OK · `git diff --check` clean · no secrets in diff. ESLint blocked locally by pre-existing `typescript-eslint does not support TS 7.0` toolchain issue.

## Not done
No Netlify env change (pooled URL not available), no deploy, no Spec 44 implementation beyond Phase 0. AI Analysis root cause needs its own log window. Lesson 175.
