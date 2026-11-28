# Flow — 2026-11-29 OTP login crash + Spec 43/44 session

1. Read `.agents/specs/43-*.md`, `.agents/plans/43-*.md`, `.agents/specs/44-*.md`, `.agents/plans/44-*.md`. Found Spec 43 already merged (PR #156, `6343f53`) and Spec 44 explicitly planning-only pending approval.
2. Triaged the supplied 2 h prod log: `ChunkLoadError` (known pre-fix build), 30 s gateway kills, Chartink 419 → TV fallback, Google Sheets `invalid_grant`, NIFTY 50 3 s count timeout.
3. User reported OTP login errors; traced `lib/auth.ts` `authorize()` → OTP branch → `jwt()`/`events.signIn()` blocking DB writes; added bounded helper + test.
4. User reported Analytics/calendar/recommendations errors and a function crash; traced unhandled `startCronDaemon()` rejection in `instrumentation.ts` + Prisma `fetch failed` stack; added `.catch()` + regression test.
5. Checked prod env via Netlify MCP `manage-env-vars(getAllEnvVars)` and DB status via Prisma Remote `list_prisma_postgres_databases` (ready). Netlify CLI linked (`netlify status`); `netlify logs:function ___netlify-server-handler` streamed the decisive errors: `Unable to connect to the Accelerate API` (network/DNS) on index hydration + announcements, plus repeated 19–25 s cold starts and TTFB 23.6 s. Prisma Remote SQL connectivity check required MCP approval (not granted) — no query run; no remote resources created/modified.
6. Implemented performance mapping in `lib/services/swingPerformanceService.ts` with test in `lib/__tests__/swingPerformanceService.test.ts`.
7. Browser trace showed `502`/`504` at ~30 s on `/` and `/api/recommendations`. Tried deferring the awaited 14 s SQLite boot sync; 14 `sqlite.test.ts` cases broke → reverted that change. Kept the non-blocking intelligence-cache warm and the daemon `.catch()`.
8. Verification: targeted Jest **65/65** (auth/perf/instrumentation/session) plus **142/142** (sqlite + instrumentation suites); `npx tsc --noEmit` clean; doc-size gate OK. ESLint blocked locally by pre-existing toolchain issue (`typescript-eslint does not support TS 7.0`) — not caused by these changes.

## Files touched
- `lib/auth-db-timeout.ts` (new)
- `lib/auth.ts`
- `instrumentation.ts`
- `lib/services/swingPerformanceService.ts`
- `lib/__tests__/authDbTimeout.test.ts` (new)
- `lib/__tests__/instrumentation.test.ts`
- `lib/__tests__/swingPerformanceService.test.ts`
- `.agents/session-todos.md`, this session folder

## Commit / PR
- User authorized commit/push/PR. Commit `d4211b0` (`fix-prod-crash-otp-429-pooled-tcp`), pushed to `origin/feature/spec43-44-auth-otp-perf`, PR **#169** opened against `main`. Pre-commit hooks green; working tree clean.

## Not done / blockers
- No deploy: the two crash/login fixes only take effect after deploying this branch. Prod currently serves the old build.
- Spec 44 Phase 1+ blocked on strategy decision (A/B), release policy, rehearsal env, and approval.
- AI Analysis root cause still needs the log window when the button was clicked; no AI calls appeared in the supplied logs.
