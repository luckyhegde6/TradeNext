# Session flow — 2026-12-11-72df774a

## Code / config touched (pre-implementation)
- `.agents/handoffs/active/latest.md` — consolidated RCA + fix plan handoff (carried onto fix branch).
- `.agents/sessions/2026-12-11-72df774a/decisions.md` — RCA + decisions.
- Branch created: `fix/serverless-db-pool-cap` from `main`.

## Investigation path
1. PR #182/#183 metadata + GitHub check runs (`gh run view 48650984705` pass / `48650984638` fail) — split Netlify vs Prisma Cloud failures.
2. Pasted Netlify logs 02:57–03:00 + admin-check logs 03:04–03:05 — classify errors.
3. Source trace: `lib/prisma.ts`, `lib/db/server.ts`, `instrumentation.ts`, `leader.ts`, `lib/netlify.ts`, `prisma.config.ts`, `netlify.toml`.
4. Read-only subagent probe (`explore`, `ses_d9e1930c6ffeNhuA2ggQkKITl9`) — completed, Tier A confirmed; git state at probe: main + 1 modified file (handoff).

## Corrected RCA (user correction, 2026-12-11)
- `DATABASE_URL` is ALREADY pooled; `DIRECT_URL` is proper. Do NOT claim the runtime uses a direct `db.prisma.io` URL or that the `prisma_migration` role issue comes from a direct URL.
- Corrected cause: many lambda instances each open their own pg pools (up to 10 slots across `lib/prisma.ts` + `lib/db/server.ts`) through the pooled endpoint; aggregate client/backend connections exceed the pooled endpoint's capacity and the DB role's connection limit (`53300`: `too many connections for role "prisma_migration"`, `remaining connection slots are reserved for roles with the SUPERUSER attribute`).
- Fix: cap per-instance pools on Netlify (`max: 2`, `min: 0` in `lib/prisma.ts`; `max: 2`, `min: 0` stays in `lib/db/server.ts`), with `PRISMA_DB_POOL_MAX` positive-integer override. No env change needed from the implementer; no production verification until user deploys.

## Implementation (complete, committed)
- `lib/__tests__/pool-limits.test.ts` — NEW focused TDD test (4 cases): Netlify → `{max:2,min:0}`, non-Netlify → `{max:5,min:1}`, `PRISMA_DB_POOL_MAX` override honored, invalid overrides ignored. Asserts the pure resolver's returned config, no mock internals.
- `lib/db-guard.ts` — added pure `resolveDbPoolLimits(env = process.env, isServerless = false): DbPoolLimits` beside `resolveQueryTimeoutMs`: `max` = positive-integer `PRISMA_DB_POOL_MAX` override else `isServerless ? 2 : 5`; `min` = `isServerless ? 0 : 1`. No new env detection logic.
- `lib/prisma.ts` — imported `isNetlifyRuntime` from `./netlify` + `resolveDbPoolLimits`; `guardPool(new Pool({...}))` now uses destructured `max`/`min` instead of literal `5`/`1`; all other Pool options unchanged.
- `lib/db/server.ts` — imported `resolveDbPoolLimits` from `../db-guard` + `isNetlifyRuntime` from `../netlify`; `poolQuery = new pg.Pool({...})` uses destructured `max`; `min: 0` and all other options unchanged.
- Reused existing `isNetlifyRuntime()` detector only; no new detector, no env/schema/package/prod/DB change. Committed `d05e1d3`, pushed `fix/serverless-db-pool-cap`, PR #184 created; no merge/deploy.

## Verification evidence (all commands run; exact outputs)
- **TDD RED** — `npx jest lib/__tests__/pool-limits.test.ts --runInBand`: `Test Suites: 1 failed, 1 total; Tests: 4 failed, 4 total`, each `TypeError: (0 , _dbguard.resolveDbPoolLimits) is not a function`. Expected reason (resolver absent).
- **TDD GREEN** — same command after implementation: `Test Suites: 1 passed, 1 total; Tests: 4 passed, 4 total`, exit 0.
- `npx tsc --noEmit` — no output (clean, exit 0).
- `npm run test` (alone) — `Test Suites: 145 passed, 145 total; Tests: 4 skipped, 2114 passed, 2118 total; 0 failed`. Pre-existing "Cannot log after tests are done"/worker-teardown noise present; no failures.
- `npm run lint` — 0 errors (pre-existing `react(purity|immutability|set-state-in-effect)` warnings only), `EXITCODE=0`.
- `npm run quickbuild` — compiled + `Generating static pages (198/198)`, `EXITCODE=0`.
- `node scripts/dev-checks/check-doc-sizes.mjs` — `TOTAL 159.2 KB (budget 256.0 KB)`, `OK: injected context is within budget`, `EXITCODE=0`.
- `git diff --check` — no output, `EXITCODE=0`.

## Shipping
- **Scope:** pool cap + skip Prisma Cloud check + doc sweep. Two-part change; no schema/package/env/prod; `Tradenext` untouched.
- Commit `d05e1d3` `fix(db): cap serverless pg pools + drop Prisma Cloud check`. Pre-commit hooks passed (`tsc`, `tsc-baseline` 0/0, forbidden patterns, Swagger, logger, **Jest full suite**, doc sizes, diff checks); quickbuild warning gate + Playwright skipped (opt-in); no `--no-verify`. `.pr-body.txt` removed after PR.
- Pushed `fix/serverless-db-pool-cap`. PR **#184** `https://github.com/luckyhegde6/TradeNext/pull/184`. No merge/deploy. PR #182 closed. Prisma Cloud check remedy chosen **skip check**; removed `.github/workflows/prisma-deploy.yml`. Rename-app + Console adopt/destroy + disable-draft alternatives documented but not chosen.

## Not done / blocked
- No env change needed from implementer (`DATABASE_URL` already pooled, `DIRECT_URL` proper); no runtime/role change by this agent. No Console write; `Tradenext` not deleted.
- No production verification until user merges + redeploys. Check fresh `53300`, `SqlConnectionError`, `CONTRACT.SIGNATURE_READ_FAILED`, SQLite, leader; `pg_stat_activity`, `max_connections`, role limit; `/api/users`, recommendations, admin workers; `totalRows=3117`. If cap insufficient: gate non-leader boot DB work.
