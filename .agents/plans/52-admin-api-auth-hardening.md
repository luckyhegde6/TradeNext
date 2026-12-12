# Implementation Plan — Admin API Auth Hardening (Spec 52)

> **Status:** APPROVED 2026-12-12 by explicit user instruction. Execute in order; verify each step.
> **Spec:** `.agents/specs/52-admin-api-auth-hardening.md`
> No schema/package/env/prod; no auto git; no nested subagents.

## Goal

Enforce session + role checks before side effects on seven API paths, without changing authorized behavior.

## Architecture

Route-level guard at the top of each handler → existing business logic unchanged. Admin routes reuse `requireAdmin()` from `lib/services/decision-engine-tuning/http.ts`; `/api/alerts/check` uses `auth()` for any signed-in user. The public analytics tab handles 401/403 gracefully.

## Global Constraints

- Guard before any Prisma/NSE/spawn/cache mutation.
- 401 unauthenticated, 403 non-admin; no internals in the body.
- `logger` only; preserve existing success contracts.
- Targeted tests first (RED), then minimal change (GREEN).
- Parallel-stream files untouched; no auto git.

## Steps

1. **Write failing route tests** `lib/__tests__/apiAuthHardening.test.ts` for the 7 paths: 401 unauth, 403 non-admin (admin paths), authorized path invokes the mocked side effect. Verify RED.
2. **`app/api/cache/route.ts`** — `requireAdmin()` before reading `action`. Verify targeted test.
3. **`app/api/ingest/run/route.ts`** + **`from-zip/route.ts`** — `requireAdmin()` before parse/spawn; keep existing Zod. Verify.
4. **`app/api/alerts/check/route.ts`** — `auth()`; 401 when no user; preserve processing. Verify.
5. **`app/api/admin/db-health/route.ts`** + **`db-usage/route.ts`** — add `role === "admin"` to the existing session check (403 for non-admin). Verify.
6. **`app/api/admin/nse/results-comparison/route.ts`** — `requireAdmin()` at the top. Verify.
7. **`app/components/MarketAnalyticsTabs.tsx`** — on 401/403 render an admin-only notice, no error dump. Verify `npx tsc --noEmit`.
8. **Gates** `npx jest <targeted>` → `npx tsc --noEmit` → `npm run test` → `npm run lint` → `npm run quickbuild`.
9. **Docs** AGENTS/CHANGELOG/TODO/Primer/agent-memory/session/handoff; no commit unless requested.

## Test Strategy

Mock `@/lib/auth` (session/null/admin/user), `@/lib/prisma` where needed, cache/spawn/ingest/NSE modules. Assert side effect not called on denial. No test weakening.

## Risks

- `/api/alerts/check` remains callable by any signed-in user and processes all users' alerts (global effect) — design concern flagged, not expanded.
- `from-zip` path confinement is a separate security follow-up.
- `db-health` callers must already send an admin session (admin page does).
- results-comparison tab must degrade, not throw.

## Review Focus

No side effect before guard; consistent status codes; no contract change for authorized callers; no secrets.

## Handoff

After plan approval/execution, verify and update docs. Merge/deploy remains user-only.
