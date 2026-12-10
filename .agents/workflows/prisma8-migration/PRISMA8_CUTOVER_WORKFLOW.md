# Prisma-8 Migration Cutover Workflow — baseline → parity → rehearse → cutover → rollback gate

> Reusable runbook for Spec 44. Current state is **hybrid, not pure Prisma 8**:
> `prisma`/`db` (Prisma 7, transitional) plus `prisma8`/`db8` (Prisma 8 RC) in
> `lib/prisma.ts`; partial call-site migration; **not production; not tested**.
> Source of truth: `.agents/docs/prisma-8-upgrade.md`,
> `.agents/docs/prisma-8-call-site-migration.md`, `.agents/specs/44-prisma-8-upgrade.md`,
> `.agents/plans/44-prisma-8-upgrade.md`, `docs/designDoc/ph44-prisma-8-upgrade-design.md`,
> `prisma.config.ts`, `package.json`, `netlify.toml`. No new tooling; no schema/package/env/prod
> changes without explicit user approval. **Not tested by this doc pass.**

## 0. Preconditions (all must hold before any migration command)

1. `git status` / `git branch --show-current`; work in the dedicated Spec 44 branch and do not overwrite other work.
2. Session memory **before** code: `.agents/sessions/<YYYY-MM-DD>-<hash8>/{decisions.md,flow.md}` (`.agents/rules/session-decisions-flow.md`).
3. **Explicit user approval** for DB writes, migration, package changes, env changes and any production action. An uncommitted working tree is not a grant.
4. Non-production rehearsal DB with a current backup and a tested restore path; write the rollback plan in `decisions.md` before step 3.
5. `DATABASE_URL` + `DIRECT_URL` must be direct, non-pooled endpoints. `getMigrationUrl` is `DIRECT_URL || getDatabaseUrl()` — a fallback to a pooled or Accelerate URL is a **blocker**, not a retry.
6. No `.env*` reads or output; no secrets; no `migrate reset --force`; no `db drop`. If a CLI blocks a destructive command: STOP → INFORM → EXPLAIN → VERIFY → WAIT.

## 1. Contract first — no DB

```
npx prisma contract emit          # regenerates prisma/generated/contract.json + contract.d.ts; no DB
npx prisma db verify              # local/dev contract marker + schema check (not a production claim)
```

- Native contract source is `prisma/contract.prisma`; `prisma.config.ts` uses `definePrismaConfig` + `ormConfig` with `contract` + retained `prisma/schema.prisma`. `prisma/schema.prisma` stays until the cutover is approved.
- **Never** hand-edit `prisma/generated/*`. **Never** use `prisma generate`, `prisma validate`, `prisma migrate dev` or `prisma migrate deploy` on this workflow — those are Prisma 7 commands and are removed/redirected in the Prisma 8 CLI.
- `postinstall` and the Netlify build command run `npx prisma contract emit`; keep it idempotent and DB-free.

## 2. Parity before cutover (call sites, one file at a time)

- One domain per change; keep the file's Jest suite green; never mix `prisma.<model>` and `db8.orm.public.<Model>` in the same function; do not migrate a domain with no test (`lib/sqlite.ts` is a separate SQLite mirror — leave it alone).
- Transform contract: `findUnique` → `first`, flat `create`/`update` payloads, `upsert` with `conflictOn`, `db8.transaction(async tx => …)`, raw lane via `db8.query(db8.raw.sql…)` with explicit codecs, `db8.execute(...).affectedCount()`.
- Preserve cross-cutting behavior: plan-limit breaker, ops/write budget, per-query timeout, SQLite mirror fallback, `null → HOLD`, `P2002 → 23505` benign conflict; **Decimal comes back as `string`** — audit `.toNumber()`/Decimal arithmetic before converting at the boundary.
- Gate per slice: `npx tsc --noEmit`, targeted Jest, `npm run lint`, `npm run quickbuild`. No test weakening.

## 3. Rehearse on a non-production DB

```
npx prisma db sign              # sign/baseline the migration history — non-prod, with grant
npx prisma migration plan       # review the plan before applying it
npx prisma db migrate           # apply the planned migration — local/CI rehearsal only
npx prisma db verify            # confirm marker + schema after apply
```

- `npx prisma db update` is for **disposable non-production** databases only; **never** production.
- **Never run `prisma db migrate` in the Netlify build** (P1001 / build-time connectivity). The Netlify command is `prisma contract emit && preserve-mirror && quickbuild`; migration is a separate, granted step.
- Record the exact plan output, timings and restore result in `flow.md`. If the plan is unclear, stop and ask; do not guess a migration.

## 4. Production cutover — user-only

1. Present evidence: parity gates, rehearsal output, backup + restore proof, plan output, rollback steps.
2. **User** approves and performs/authorizes every production command and deploy. The agent does not run it on its own.
3. Keep both clients exported until verification is complete; remove Prisma 7 packages only in a **separate, explicitly granted** package change.
4. Rollback trigger: contract-marker mismatch, failed parity gate or data anomaly → restore the backup, revert code, re-run `db verify` on the restored DB; record the outcome before retrying.

## 5. Verification + documentation

```
npx tsc --noEmit
npm run test                     # RUN ALONE — Windows cmd quirk
npm run lint
npm run quickbuild               # Netlify deploys this same command
npx playwright test --project=chromium   # UI-visible changes only
```

- Apply `docs-updater` immediately: `AGENTS.md` version row/bullets, `.agents/CHANGELOG.md` + `.agents/changelog/versions-v3.64.md`, `TODO.md`, `Primer.md`, `agent-memory.md`, `Lessons.md`, handoff/session files; Swagger only if an API contract changed.
- **Do not claim tested** unless the commands above were actually run in this session; rehearsal on non-prod is not a production-cutover claim.

## Gate summary

| Gate | Where | Blocking condition |
|------|-------|--------------------|
| Contract emit | local + CI + Netlify build | generated artifact missing or hand-edited |
| Parity | local | targeted test red, client mix in one function, Decimal assumed |
| Rehearsal | non-prod only | no backup/restore proof, pooled URL, unclear plan |
| Cutover | user-only | no explicit approval, no rollback path |
| Docs | local | mandatory doc matrix incomplete |

## Anti-patterns

- Treating the hybrid tree as pure Prisma 8, or claiming production cutover from a docs-only pass.
- Running `prisma db migrate` on Netlify or `prisma db update` in production.
- Assuming `P2021`/`P2025` are already remapped in the shared guard (they are not).
- Migrating `lib/sqlite.ts`, deleting the Prisma 7 export early, or weakening a test to go green.

## Sources

`.agents/docs/prisma-8-upgrade.md` · `.agents/docs/prisma-8-call-site-migration.md` · `.agents/specs/44-prisma-8-upgrade.md` · `.agents/plans/44-prisma-8-upgrade.md` · `docs/designDoc/ph44-prisma-8-upgrade-design.md` · `AGENTS.md` · `.agents/rules/session-decisions-flow.md` · `ecc-conventions`
