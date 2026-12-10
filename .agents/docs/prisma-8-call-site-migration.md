# Prisma 8 call-site migration (Plan 44 Phase 3) — transforms & review guide

> **2026-12-07 update: the migration is complete (local).** `@/lib/prisma` now exports
> only the Prisma 8 runtime: `prisma` / `db` / default = `db8`. There is no Prisma 7
> client to mix with. The guide below is kept as the historical transform reference;
> for API differences found during the port see `Lessons.md` 188–189.

Bounded, manual pilot guide. It is **not** a codemod framework: apply one file at a
time, keep the file's Jest suite green, and review the diff. During the migration
`@/lib/prisma` exported both clients:

- `prisma` / `db` / default → Prisma 7 client (`prisma.<model>.<op>`), transitional.
- `prisma8` / `db8` → Prisma 8 runtime (`db8.orm.<namespace>.<Model>`, `db8.raw`).

Never mix both clients in one function. Do not migrate a domain that has no test.

## Transform table

| Prisma 7 | Prisma 8 (`db8`) | Notes |
|---|---|---|
| `prisma.user.findUnique({ where: { email } })` | `db8.orm.public.User.first({ email })` | Namespace `public`; model is PascalCase. `first()` adds `LIMIT 1`. |
| `prisma.user.findFirst({ where, orderBy })` | `db8.orm.public.User.where({...}).orderBy(...).first()` | |
| `prisma.user.findMany({ where, select, include, orderBy, take, skip })` | `db8.orm.public.User.where(...).select(...).include(...).orderBy(...).limit(...).offset(...).all()` | `all()` is single-consumption; `await` buffers once. |
| `prisma.user.count({ where })` | `db8.orm.public.User.where(...).aggregate((a) => ({ total: a.count() }))` | Returns `{ total }`, not `number`. |
| `prisma.user.create({ data: { ... } })` | `db8.orm.public.User.create({ ... })` | Flat values — no `data` wrapper. |
| `prisma.user.update({ where, data })` | `db8.orm.public.User.where({...}).update({...})` | `where` is required before `update`. |
| `prisma.user.upsert({ where, create, update })` | `db8.orm.public.User.upsert({ create, update, conflictOn: { email } })` | `conflictOn` must name the unique constraint unless it is the primary key. |
| `prisma.user.delete({ where })` | `db8.orm.public.User.where({...}).delete()` | |
| `prisma.$transaction(async (tx) => { tx.user.create(...) })` | `db8.transaction(async (tx) => { tx.orm.public.User.create(...) })` | Run every query through `tx`. |
| `prisma.$queryRaw\`SELECT ...\`` | ``db8.query(db8.raw.sql`SELECT ...`.returnsRow({ col: 'pg/text@1' }).build())`` | Declare each column's codec id. |
| `prisma.$executeRaw\`UPDATE ...\`` | ``db8.execute(db8.raw.sql`UPDATE ...`.affectedCount().build())`` | Resolves `{ affectedRows }`. |
| `import type { Prisma, User } from '@prisma/client'` | `import type { Models } from '@/prisma/generated/contract'` (`Models.public_User`) and `@prisma/orm-postgres/orm-client` input types | See the `prisma-8` skill `queries.md` § *Naming model and result types*. |

## Review checklist (per file)

- [ ] The file imports `db8`/`prisma8` (or `tx` inside `db8.transaction`) and no longer calls `prisma.<model>`.
- [ ] `findUnique` became `first({ uniqueField })`; no `where` wrapper left behind.
- [ ] `create`/`update`/`upsert` payloads are flat and `conflictOn` is set for non-PK upserts.
- [ ] Every `all()` result is awaited/consumed once (no double consumption).
- [ ] Error handling still catches the same failures: Prisma 7 `P2002` → Prisma 8/PostgreSQL `23505` (`lib/db-utils.ts isBenignUniqueConflict`), connection/plan-hold predicates unchanged.
- [ ] Plan-limit breaker checks and SQLite mirror fallbacks were preserved, not deleted.
- [ ] Nullability: a missing row is `null` in both APIs; any `null → HOLD`/default mapping is untouched.
- [ ] Tests mock `db8.orm.public.<Model>` with the same method names the file calls; no test weakened or skipped.
- [ ] `npx tsc --noEmit`, the file's Jest suite, and `npx eslint <file>` pass.
- [ ] No other domain touched; Prisma 7 packages and the app-wide `prisma` export stay in place.

## Known traps

- Prisma 8 model roots are namespaced (`db8.orm.public.MarketCache`); a flat `db8.orm.MarketCache` only exists on SQLite.
- JSON columns: Prisma 8 returns the stored JSON value; keep the existing stable-stringify comparison before deciding a write is needed.
- **Decimal columns are returned as `string`.** Prisma 8 returns `Decimal` columns as a string (Prisma 7 returned a `Decimal` object). `Number(value)` is equivalent for arithmetic, but audit for `.toNumber()`, Decimal arithmetic (`plus`/`minus`/`mul`/`div`/`cmp`), `Decimal.isDecimal`, and `new Decimal(...)`:
  ```
  rg -n "\.toNumber\(|Decimal\.isDecimal|new Decimal|\.plus\(|\.minus\(|\.mul\(|\.div\(|\.cmp\(" lib app --glob "*.ts" --glob "*.tsx"
  ```
  (or `grep -rnE ...` where ripgrep is unavailable). Fix by converting once at the boundary with `Number(...)` or `new Decimal(String(value))`, never by assuming the old object shape.
- Interactive transactions are bounded; do not move long fan-out work inside one.
- Raw lane plans are built with codecs; a wrong codec id fails at execution, not at build time.
- `lib/sqlite.ts` is a separate SQLite mirror, not Prisma 8 — never migrate it in this phase.
