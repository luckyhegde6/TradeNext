# Workflow: DB Migration

> Pluggable no-nested workflow. Agent: `db-migration`. Adapt `devops`; reuse `integrator`, `bug-hunter`. **No schema/package/env/prod without explicit approval; NO DB migration execution.** Not tested unless run + observed.

## Skills

`prisma-8` + `prisma-cli` + `prisma-client-api` + `prisma-database-setup` + `prisma-driver-adapter-implementation` + `prisma-postgres` + `systematic-debugging` + `verification-before-completion`. Plus `ecc-conventions`. 

**Repo note:** TradeNext currently uses **Prisma 7** (`prisma@7`, `@prisma/client`, `prisma-upgrade-v7`, schema `prisma/schema.prisma`), not Prisma 8 (`@prisma/orm-*`, `contract.prisma`, `prisma contract emit`). The `prisma-8` skill applies only if project uses `@prisma/orm-postgres`/`@prisma/orm-sqlite`/`@prisma/orm-mongo`. Currently not. Don't invent `.prisma/client/default`. `prisma-cli` commands reference, but no execution. `prisma-driver-adapter-implementation` for driver-adapter work. No Prisma-Remote writes. 

## Constraints

No nested; no `experimental.subagent_depth`. No auto git. No `.env*`. No package installs. **No schema change without explicit approval. No DB migration execution.** No production. No `migrate reset --force`. No `db drop`. No `prisma migrate`/`migrate deploy`/`migrate dev`/`db push`. No `prisma generate` against prod. No Prisma-Remote writes. No `prisma contract emit`. No tested claim unless run + observed. Serialize shared; no shared-file parallel (`prisma/schema.prisma`, `prisma/migrations/*` serialized). No auto `gh` push/merge/PR. 

## Steps

1. **Read state** + `git status`. Read `prisma/schema.prisma`, existing `prisma/migrations/*`, `.agents/docs/` DB-migration ledger, callers, raw SQL (camelCase column names!). 
2. **Approval**: explicit user approval for schema change + migration. No schema/package/env/prod without. 
3. **Plan** backward-compatible migration; no destructive; additive preferred; safe rollback; `systematic-debugging`. 
4. **Edit schema** `prisma/schema.prisma` + create `prisma/migrations/<ts>_<name>/migration.sql` ONLY after approval. Update types. 
5. **No execution**: do not run `prisma migrate`, `db push`, `migrate reset`, `db drop`, `prisma generate` on prod, Prisma-Remote writes. Verification = read-only inspect + targeted tests + `npx tsc --noEmit`. Actual apply is separate explicitly-approved action. 
6. **Verify** (`verification-before-completion`): `npx tsc --noEmit`, `npm run test` alone, `npm run lint`, `npm run quickbuild`. No tested claim without observed. `P6003`/hold → no work. 
7. **Docs**: `doc-writer`; `.agents/docs/` migration ledger; `AGENTS.md`/CHANGELOG/TODO/Primer/agent-memory/Lessons; note no execution. No auto git. 

## Output

Migration plan + schema diff + verification evidence + `Ruling` + blockers/next; not tested unless run + observed; **execution not performed**.
