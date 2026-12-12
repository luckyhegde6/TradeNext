# Spec Document — 52. Admin API Auth Hardening

> **Status:** APPROVED 2026-12-12 by explicit user instruction ("approved the new specs, proceed with the auth…"). Small security hardening; no schema/package/env/prod change.
> **Capability:** direct user-approved security fix, no new product capability (repo §Spec-Driven allows bugfix/security change with spec).

## 1. Overview

Close unauthenticated or insufficiently authorized API surfaces found during the 2026-12-12 admin audit:
`/api/cache`, `/api/ingest/run`, `/api/ingest/from-zip`, `/api/alerts/check`, `/api/admin/db-health`,
`/api/admin/db-usage`, `/api/admin/nse/results-comparison`.
**Why:** cache clearing and DB ingestion were callable without a session; from-zip spawned a detached process with a caller path; admin routes under-enforced roles; results-comparison had no guard at all.

## 2. Routes

| Method | Path | Current | Required |
|---|---|---|---|
| GET | `/api/cache` | no auth | admin session |
| POST | `/api/ingest/run` | no auth | admin session |
| POST | `/api/ingest/from-zip` | no auth | admin session |
| POST | `/api/alerts/check` | no auth | authenticated user session |
| GET/PATCH | `/api/admin/db-health` | `auth()` only | + `role === "admin"` |
| GET | `/api/admin/db-usage` | `auth()` only | + `role === "admin"` |
| GET | `/api/admin/nse/results-comparison` | no guard | admin session |

Admin denial: `401` unauthenticated, `403` authenticated non-admin. `/api/alerts/check`: `401` unauthenticated.
No public contract is removed: the only UI caller of results-comparison must handle denial; cache/ingest callers are admin surfaces.

## 3. Database Schema

`n/a` — no model or migration change.

## 4. Functions

- `requireAdmin()` reused from `lib/services/decision-engine-tuning/http.ts` for admin routes, or the local repo guard pattern where that import would be inappropriate. It returns 401/403 `NextResponse`.
- `/api/alerts/check`: `auth()`; if no `session.user` return 401; preserve all alert processing.
- `/api/admin/nse/results-comparison`: guard before any NSE/DB work.
- `app/components/MarketAnalyticsTabs.tsx`: on 401/403 show an admin-only notice instead of an error dump; no retry loop.

## 5. Files

- `app/api/cache/route.ts`
- `app/api/ingest/run/route.ts`
- `app/api/ingest/from-zip/route.ts`
- `app/api/alerts/check/route.ts`
- `app/api/admin/db-health/route.ts`
- `app/api/admin/db-usage/route.ts`
- `app/api/admin/nse/results-comparison/route.ts`
- `app/components/MarketAnalyticsTabs.tsx` (denial handling only)
- `lib/__tests__/apiAuthHardening.test.ts` (new) or per-route tests.

## 6. Dependencies

None new. Reuse `@/lib/auth`, `NextResponse`, existing logger.

## 7. API Contract

Success shapes unchanged. New denial shapes: `{ "error": "Unauthorized" }` 401; `{ "error": "Forbidden" }` 403. No secret or internals in the body.

## 8. UI/UX

`n/a` for new UI. Existing admin pages continue with an admin session. Public analytics tab shows a short "Admin access required" state if the operator is not an admin. Loading/error states preserved.

## 9. Rules & Guardrails

- Validate before work: auth first, then Zod (existing), no DB/NSE/spawn before guard.
- No secrets/PII in logs; `logger` only.
- Preserve all existing response shapes and business logic for authorized callers.
- No schema/package/env/prod; no auto git.

## 10. Expected Behavior

1. Unauthenticated calls to all seven paths return 401 (no side effects).
2. Authenticated non-admin gets 403 on admin paths.
3. Admin gets the existing successful behavior.
4. `/api/alerts/check` remains usable by a signed-in user.
5. No cache is cleared, no ingestion runs, no process is spawned, no NSE call is made on denial.

## 11. Error Handling

| Case | Response | Log |
|---|---|---|
| No session | 401 | warn |
| Non-admin on admin path | 403 | warn |
| Internal failure after auth | existing 500 | error |

## 12. Test Strategy

Route tests with mocked `auth()` and side-effect modules:
- each path: unauthenticated → 401 and side effect not called;
- admin paths: non-admin → 403 and side effect not called;
- admin → existing behavior invoked;
- alerts/check: signed-in user → processing invoked;
- results-comparison: denial doesn't call NSE.

## 13. Performance

One session lookup per request; no new DB query.

## 14. Security

This is the security change: close unauthenticated cache/ingest, detached process, global alert trigger, and under-enforced admin routes. `from-zip` still accepts a caller path; path confinement is a **separate follow-up** (flagged, not invented here).

## 15. Definition of Done

- [ ] Guards added; targeted tests RED→GREEN.
- [ ] `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`.
- [ ] Docs updated; no schema/package/env/prod; no auto git.
