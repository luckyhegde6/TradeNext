# Decisions — 2026-11-29 OTP login crash + Spec 43/44 session

## Root causes (from prod log 20:08–22:00 UTC)
1. `ChunkLoadError` on `/` = old prod build carrying removed `prune-standalone.mjs` patch. Current `main` (`8e1be88`) is fixed; **deploy is user action**, no code change.
2. OTP login hung to `Duration: 30000 ms`: `lib/auth.ts` `authorize()` OTP branch bypasses DB, but `jwt()` → `createUserSession()` and `events.signIn()` → `createAuditLog()` are unbounded blocking DB writes. Decision: bound both with a 2.5 s `Promise.race` helper (`lib/auth-db-timeout.ts`), keep writes when DB healthy, warn+continue on timeout. Do not change the OTP branch.
3. Function crash "An unknown error has occurred": unhandled promise rejection from Prisma/Accelerate `fetch failed` during boot. `instrumentation.ts:57` `startCronDaemon().then(...)` had no `.catch()`. Decision: add catch + non-fatal warn; a transient DB fetch failure must degrade, not crash the function. Also made the intelligence-cache warm non-blocking (`void` instead of `await`) so a Prisma query cannot hold a cold start.
3a. Tried deferring the 14 s Prisma→SQLite boot sync inside `initSqliteBackup()`; reverted — 14 tests pin the contract that `await initSqliteBackup()` completes boot hydration. Cold-start latency remains a known risk; deferring it needs a separate, test-backed change.
4. `LONG/SHORT/OBSERVE` vs tracker vocabulary: `evaluateSwingSignalStatus` compared raw `aiRecommendation` to `"SELL"`, so a stored `SHORT` was scored as BUY. Decision: normalize in the shared evaluator (`LONG→BUY`, `SHORT→SELL`, `OBSERVE→HOLD`), matching the existing `swingActionToRecommendation` helper contract.

## Env / DB verification (Netlify MCP + Prisma Remote)
- Prisma Postgres DB `db_cmikwbg4q06d33nfjnpxjio09` (project `TradeNext`) status **ready**; connection-string inventory shows the Netlify API key was created 2025-11-29 (newer keys exist).
- Netlify CLI function logs gave the decisive evidence: `Error: Unable to connect to the Accelerate API. This may be due to a network or DNS issue` and `Announcements DB Error ... Unable to connect to the Accelerate API`. So env vars are loaded and the managed DB is up, but Netlify's runtime cannot reach the legacy `accelerate.prisma-data.net` HTTP API. Prisma docs' recommended fix is to switch the same Prisma Postgres DB to a pooled TCP connection (`postgresql://`) instead of an Accelerate URL — that removes the HTTP fetch path entirely. Requires user rotation of Netlify `DATABASE_URL`; not done here.
- Netlify prod env has `DATABASE_URL`, `ACCELERATE_URL`, `DATABASE_REMOTE` (all `prisma+postgres://accelerate.prisma-data.net/...`), `ADMIN_OTP`, `ADMIN_EMAIL`, `AUTH_SECRET`, `NEXTAUTH_URL` set in production context. No missing DB URL variable found.
- Note (not changed): `AUTH_SECRET` is the literal placeholder `"your-super-secret-random-string"` (with quotes) — weak/placeholder, needs user rotation outside this session.
- `◇ injected env (0) from .env` lines are dotenvx notices (no `.env` in the serverless bundle); Netlify injects env via `process.env`, so they are not evidence of missing vars.

## Pooled-TCP switch (user approved 2026-11-29)
- Code side done: `lib/prisma.ts` production picks `DATABASE_URL` as authoritative; `postgresql://` goes through `PrismaPg`/`pg.Pool` instead of `accelerateUrl` + `withAccelerate()`. `cacheStrategy` is already guarded for non-Accelerate clients. `cacheStrategy` boundary helper unchanged.
- Prisma MCP requires an additional sponsor approval inside Prisma Console; chat approval does not satisfy it. Pending approval IDs: SQL connectivity check `eqhnr87oj6qhp2n47c0kz52g`, new pooled-TCP connection string `pj6nv92ddkufvyw8jpd2f7vp`. Approve at `https://console.prisma.io/cmikwa7nv06ct3nfjfkucd6gf/settings/agents/mcp_0175605b7c9e40197ad1a19fcb058fa1b35f984df5cf190da73392c18b384903?tab=approvals`.
- After approval: read `directConnectionString` from the new connection string, upsert Netlify `DATABASE_URL` (production + preview + branch-deploy + dev contexts) via Netlify MCP `manage-env-vars(upsertEnvVar)`, keep secrets out of repo/chat, then verify login and pages. `DATABASE_REMOTE`/`ACCELERATE_URL` may remain set but are no longer used while `DATABASE_URL` is present.

## AI 429 (same session)
- Root cause: active model `google/gemma-4-26b-a4b-it:free` is rate-limited upstream; rotating `OPENROUTERKEY` cannot help. `isQuotaExhausted()` treated ANY HTTP 429 as account-wide exhaustion, so the configured fallback chain (`openrouter/free`, `openrouter/auto`, `nvidia/nemotron-3-ultra-550b-a55b:free`) was skipped and the raw provider error surfaced. Fix: only `free-models-per-day` / 402 credits count as account-wide; provider-specific 429 lets the chain continue. Tests 57/57.
- Optional user action: switch the active model in `/admin/ai-config` to the built-in `nvidia/nemotron-3-ultra-550b-a55b:free` (code default, known-working) to stop burning a failed call per request.

## Scope decisions
- Spec 43 is already merged (`6343f53`); only the performance mapping was outstanding. No re-implementation.
- Spec 44: Phase 0 (read-only inventory/baseline) only. No dependency/schema/migration changes until user picks Option A vs B and confirms a rehearsal env. No remote DB/branch creation without explicit approval.

## Git
- New branch `feature/spec43-44-auth-otp-perf` from `main`. No commit/push/merge/deploy without explicit user request.
