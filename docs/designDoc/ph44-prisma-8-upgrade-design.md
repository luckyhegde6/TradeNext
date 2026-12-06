# Prisma-8 Transitional Runtime & Shared DB Guard (Spec 44 / Plan 44) (v3.64.0 draft)

> **Executive summary.** TradeNext on branch `feature/prisma-8-upgrade` moves from a single
> Prisma 7 runtime toward a **transitional dual runtime** (Plan 44, phases 1–3 in progress).
> A native Prisma-8 contract source `prisma/contract.prisma` + `prisma.config.ts`
> (`definePrismaConfig`/`ormConfig`, `contract` + `migrations.dir` + `output`) replaces
> `prisma7Schema(...)`. `prisma contract emit` produces `prisma/generated/contract.{json,d.ts}`.
> `lib/prisma.ts` keeps the Prisma 7 client (`prisma`/`db`, `@prisma/client@^7.10.1`,
> `@prisma/adapter-pg`, `@prisma/extension-accelerate`, `@prisma/instrumentation`, `$extends`
> `$allOperations`) **and** adds a Prisma 8 core (`prisma8`/`db8`, `@prisma/orm-postgres@^8.0.0-rc.24`,
> CLI `prisma@^8.0.0-rc.34`, `postgres({contract, pg, middleware, log})`, `contractFromJson`).
> Cross-cutting resilience (IST ops counting, `DB_WRITE_BUDGET`, plan-limit breaker `P6003`/
> `hold on your account`/`planLimitReached`, `PlanLimitOpenError`, per-query timeout
> `PRISMA_QUERY_TIMEOUT_MS`, error classification, `P2002`→`23505`, query logging, breaker
> recovery, URL selection) is extracted to a **Prisma-free shared `lib/db-guard.ts`** so both
> runtimes cannot drift. A reviewed Prisma 8 raw lane `lib/db-raw.ts` and `lib/json-types.ts`
> are added. Prisma 8 migrations use `prisma migrations/app/*` + `prisma/migrations/snapshots/*`
> (`db sign` / `migration plan` / `db migrate` / `db verify`); no `prisma generate`, no
> `prisma migrate deploy`, no `prisma db push`, no `prisma validate`, no `prisma db migrate`
> on Netlify. **Not pure Prisma 8; not production-cutover; not tested in this doc pass.**
> Prisma-7 `prisma/schema.prisma` retained; `lib/sqlite.ts` sql.js mirror unaffected.
> Call-site migration (Phase 3) is partial (e.g. `lib/services/syncedDataService.ts`,
> `lib/services/intelligence/cache.ts`, `lib/services/accelerateProbe.ts`,
> `lib/services/dividendCalendarService.ts`, `lib/services/leader.ts`,
> `lib/services/historicalPriceSyncService.ts`, `lib/services/chartinkScreenerService.ts`,
> `lib/services/alertService.ts`, `lib/index-service.ts`, `lib/db-utils.ts`).
> See `.agents/specs/44-prisma-8-upgrade.md`, `.agents/plans/44-prisma-8-upgrade.md`,
> `.agents/docs/prisma-8-upgrade.md`, `.agents/docs/prisma-8-call-site-migration.md`,
> `.agents/skills/prisma-8/`, `.agents/changelog/versions-v3.64.md`.
>
> **Constraints.** No schema/package/env/prod change in this doc; no API/UI change; no
> `lib/sqlite.ts` change; no auto git; no `.opencode/skills`; no `experimental.subagent_depth`;
> no nested subagents; **no tested claim** unless a command was run and observed.

## 1. Overview

**What already exists.** Prisma 7 baseline `prisma/schema.prisma` (Prisma-7 PSL, ~85 models),
`lib/prisma.ts` `$extends` `$allOperations` guard, `lib/db-utils.ts` Prisma-7 error classification,
`lib/otel.ts`, `lib/sqlite.ts` mirror. Spec 44 + Plan 44 planning complete; Option A (all-at-once)
selected; production cutover still gated.

**What changes.** (a) Native Prisma-8 contract `prisma/contract.prisma`. (b) `prisma.config.ts`
→ Prisma-8 `definePrismaConfig`/`ormConfig`. (c) Prisma-8 toolchain + `@prisma/orm-postgres`.
(d) `prisma contract emit` replaces `prisma generate`. (e) Prisma-8 migration workflow. (f)
Dual runtime in `lib/prisma.ts`. (g) Shared `lib/db-guard.ts`. (h) `lib/db-raw.ts` raw lane.
(i) `lib/json-types.ts`. (j) `lib/db-utils.ts` recognizes both Prisma-7 and Prisma-8 error shapes.
(k) Partial call-site migration to `db8`. (l) Docs/harness updates. Prisma-7 packages **not**
removed yet; no pure Prisma-8 claim.

**Non-goals.** Production cutover; removing Prisma-7 packages; `lib/sqlite.ts` migration;
OTel parity; Accelerate-cache parity; `prisma db migrate` on Netlify; `prisma db update` prod;
destructive reset/drop; `prisma generate`; `prisma migrate deploy`; `prisma db push`;
`prisma validate`. **No tested full-migration claim.**

## 2. Lifecycle & State Machine

Prisma 8 adoption state. Production cutover is a separate explicit-approval state.

```mermaid
stateDiagram-v2
    [*] --> Planning
    Planning --> ContractScaffold
    ContractScaffold --> RuntimeParity
    RuntimeParity --> CallSiteMigration
    CallSiteMigration --> Verification
    Verification --> HybridTransitional
    HybridTransitional --> ProductionCutoverBlocked
    Verification --> CallSiteMigration
    CallSiteMigration --> Verification
    HybridTransitional --> [*]

    state ProductionCutoverBlocked {
        [*] --> RequiresExplicitApproval
        RequiresExplicitApproval --> RehearsedNonProd
        RehearsedNonProd --> BackupRollbackReady
        BackupRollbackReady --> CutoverApproved
        CutoverApproved --> [*]
    }

    note right of HybridTransitional
        "hybrid, not pure Prisma 8;<br/>Prisma-7 packages retained;<br/>not production-cutover; not tested"
    end note
```

### Statuses

| State | Meaning |
|-------|---------|
| `Planning` | Spec 44 + Plan 44; no runtime change. |
| `ContractScaffold` | `prisma/contract.prisma`; `prisma.config.ts`; `prisma contract emit`. |
| `RuntimeParity` | `lib/db-guard.ts`; `prisma8`/`db8`; `lib/db-utils.ts`; no pure-Prisma-8 claim. |
| `CallSiteMigration` | per-file `prisma.<model>` → `db8.orm.public.<Model>`; tests stay green; no shared-file parallel. |
| `Verification` | `tsc`, Jest, lint, `quickbuild`, `contract emit`, `db verify`, raw/transaction tests. |
| `HybridTransitional` | dual runtime; Prisma-7 retained; **not** pure Prisma 8. |
| `ProductionCutoverBlocked` | explicit approval + non-prod rehearsal + `DATABASE_URL`+`DIRECT_URL` direct non-pooled + backup/rollback + no `prisma db migrate` Netlify. |
| `CutoverApproved` | **not reached in this work.** |

## 3. End-to-End Flow

```mermaid
flowchart TD
    A["schema source<br/>prisma/schema.prisma (Prisma-7, retained)"]
    B["native Prisma-8 contract<br/>prisma/contract.prisma"]
    C["prisma.config.ts<br/>definePrismaConfig + ormConfig<br/>contract + migrations.dir + output"]
    D["npx prisma contract emit"]
    E["generated artifacts<br/>prisma/generated/contract.json + contract.d.ts"]
    F["contractFromJson<br/>@prisma/orm-postgres/static"]
    G["postgres({ contract, pg, middleware, log })<br/>@prisma/orm-postgres/runtime"]
    H["pg.Pool (caller-owned)<br/>statement_timeout + query_timeout<br/>guardPool/guardQueryable"]
    I["SqlMiddleware<br/>createDbGuardMiddleware<br/>activityStarted/beforeEncode/activityEnded"]
    J["lib/db-guard.ts shared core<br/>ops + budget + breaker + error + timeout + URL"]
    K["db8.orm.public.<Model><br/>db8.transaction"]
    L["db8.query / db8.execute raw lane<br/>lib/db-raw.ts"]
    M["PostgreSQL / TimescaleDB"]
    N["Prisma-7 transitional client<br/>@prisma/client + PrismaPg/withAccelerate<br/>$extends $allOperations"]
    O["lib/sqlite.ts sql.js mirror<br/>UNAFFECTED"]

    A --> B
    B --> C
    C --> D
    D --> E
    E --> F
    F --> G
    G --> H
    H --> I
    I --> J
    J --> G
    G --> K
    K --> M
    G --> L
    L --> M
    J -.shared.-> N
    N --> M
    M -.-> O
```

### Numbered steps

1. Author native Prisma-8 PSL in `prisma/contract.prisma`; retain `prisma/schema.prisma` for Prisma-7 runtime.
2. `prisma.config.ts` selects `contract`, `db.connection`, `migrations.dir`, `output`; `getMigrationUrl` = `DIRECT_URL || getDatabaseUrl()`; `getDatabaseUrl` = `USE_REMOTE_DB=true ? DATABASE_REMOTE||ACCELERATE_URL||local : DATABASE_URL||local` (**DDL must be direct non-pooled; not verified**).
3. `npx prisma contract emit` → `prisma/generated/contract.json` + `contract.d.ts`; **no `prisma generate`**; no hand-edit generated artifacts.
4. Prisma 8 core `postgres({ contract, pg, middleware, log })`; `contractFromJson<Contract>`; caller-owned `pg.Pool`; `globalThis` singleton; Accelerate/`prisma://` rejected for `db8` (`prisma8UrlRejection`); `db8.close()`.
5. Register `tradeNextDbGuard` (`createDbGuardMiddleware`); breaker fast-fail; IST ops count once per ORM call; write-budget guard (raw lane exempt); per-query timeout at pg driver (`statement_timeout`+`query_timeout`; can't abort in-flight); `observeDbSuccess`/`observeDbError`.
6. ORM calls `db8.orm.public.<Model>…`; `db8.transaction`; raw `db8.query`/`db8.execute` via `lib/db-raw.ts`; **never mix `prisma` and `db8` in one function**.
7. Prisma-7 transitional path unchanged; shared `lib/db-guard.ts`; `lib/db-utils.ts` maps Prisma-7 + Prisma-8 errors.
8. SQLite mirror `lib/sqlite.ts` reads `dbOpsCounter`/`getIstDayKey`; `P2021` tolerance; unaffected.
9. Migration rehearsal (non-prod only, separate approval): `contract emit` → `db sign` → `migration plan` → `db migrate` → `db verify`. No Netlify `prisma db migrate`.
10. Verify: `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, raw/transaction tests, Jest suites. **Not run in this doc pass.**

## 4. Data Model

Prisma-8 is contract-driven, not app-schema-driven. No new app tables; no schema change in this work.
`prisma/contract.prisma` mirrors Prisma-7 models for Prisma-8; Prisma-7 `prisma/schema.prisma` retained.
Migration artifacts are files, not DB rows.

```mermaid
erDiagram
    PRISMA_CONTRACT ||--o{ CONTRACT_MODEL : "defines"
    PRISMA_CONTRACT ||--o{ GENERATED_ARTIFACT : "emits"
    PRISMA_CONTRACT ||--o{ MIGRATION : "plans"
    GENERATED_ARTIFACT ||--|| PRISMA8_CLIENT : "loaded by"
    PRISMA8_CLIENT ||--o{ SQL_MIDDLEWARE : "uses"
    SQL_MIDDLEWARE ||--|| DB_GUARD : "wraps"
    PRISMA8_CLIENT }o--|| PG_POOL : "queries"
    PRISMA7_CLIENT }o--|| PG_POOL : "queries (transitional)"
    PRISMA7_CLIENT ||--|| DB_GUARD : "wraps (transitional)"
    DB_GUARD ||--|| DB_UTILS : "classifies"
    PRISMA8_CLIENT ||--|| DB_RAW_LANE : "exposes"
    SQLITE_MIRROR }o--|| DB_GUARD : "reads counters (not Prisma8)"

    PRISMA_CONTRACT {
        string source "prisma/contract.prisma"
        string retained_schema "prisma/schema.prisma"
        string format "Prisma-8 PSL"
    }
    CONTRACT_MODEL {
        string name "Model"
        string namespace "public"
    }
    GENERATED_ARTIFACT {
        string path "prisma/generated"
        string contract_json "contract.json"
        string contract_dts "contract.d.ts"
    }
    MIGRATION {
        string app_dir "prisma/migrations/app"
        string snapshots "prisma/migrations/snapshots"
        string baseline "20261205T1927_baseline"
        string ref "refs/db.json"
    }
    PRISMA8_CLIENT {
        string package "@prisma/orm-postgres"
        string export_name "prisma8 / db8"
        string version "8.0.0-rc.24"
    }
    PRISMA7_CLIENT {
        string package "@prisma/client"
        string export_name "prisma / db"
        string version "7.10.1"
        string retained "transitional"
    }
    PG_POOL {
        string driver "pg"
        string statement_timeout "PRISMA_QUERY_TIMEOUT_MS"
        string query_timeout "PRISMA_QUERY_TIMEOUT_MS"
    }
    SQL_MIDDLEWARE {
        string name "tradenext-db-guard"
        string family "sql"
    }
    DB_GUARD {
        string module "lib/db-guard.ts"
        string counter "dbOpsCounter (IST day)"
        string budget "DB_WRITE_BUDGET"
        string breaker "P6003 / hold on your account / planLimitReached"
    }
    DB_UTILS {
        string module "lib/db-utils.ts"
        string prisma7 "P2002 P6003 P1001"
        string prisma8 "DRIVER.* BUDGET.TIME_EXCEEDED sqlState 23505"
    }
    DB_RAW_LANE {
        string module "lib/db-raw.ts"
        string plan "returnsRow / affectedCount"
        string codec "pg/int4@1 pg/text@1"
    }
    SQLITE_MIRROR {
        string module "lib/sqlite.ts"
        string engine "sql.js"
        string status "not Prisma 8; unaffected"
    }
```

### Source vs generated (not app schema)

| Layer | Path | Hand-edit? |
|-------|------|-----------|
| Prisma-8 contract source | `prisma/contract.prisma` | yes (reviewed) |
| Prisma-7 retained schema | `prisma/schema.prisma` | Prisma-7 runtime; not removed |
| Generated ORM | `prisma/generated/contract.json` + `contract.d.ts` | **no** (`contract emit`) |
| Prisma-8 migrations | `prisma/migrations/app/*` + `prisma/migrations/snapshots/*` | generated/reviewed; no prod auto |
| Legacy Prisma-7 migrations | `prisma/migrations/*` `migration.sql` + `migration_lock.toml` | retained |
| SQLite mirror | `lib/sqlite.ts` | not Prisma-8; unaffected |

## 5. API Surface

**No API route / OpenAPI change in this work.** `app/api/**` unchanged; Zod contracts unchanged;
no auth change. ORM-internal only. `lib/prisma.ts` public exports preserved + added:
`prisma`, `db`, default `prisma`, `prisma8`, `db8`, `contract`, `tradeNextDbGuard`,
`ACCELERATE_CACHE_TTL` (pass-through), `withAccelerateCache` (no-op placeholder),
`PrismaQueryTimeoutError`, `export * from "./db-guard"`; `PlanLimitOpenError` source `lib/db-utils`;
`WRITE_OPERATIONS`, `contractFromJson`, `postgres`, `SqlMiddleware`, `withAccelerate` are internal/imported, not re-exported. `lib/db-raw.ts`:
`rawQueryPlan`, `rawExecutePlan`, `queryRaw`, `executeRaw`, `dynamicRawQuery`, `codecParam`,
`RawColumnCodec`, `RawRowCodecs`, `RawPlanner`. `lib/json-types.ts`: `JsonValue`, `InputJsonValue`.
**Swagger/OpenAPI not updated because no API change.** No `experimental.subagent_depth`.

## 6. UI/UX

No UI change. No new page. Loading/empty/error states unaffected. `null→HOLD` mapping untouched.
`analysisMode` untouched. No responsive/dark-mode change. **Not verified in this doc pass.**

## 7. Implementation Checklist

### Phase 1 — toolchain & contract
- [x] Native `prisma/contract.prisma`; `prisma.config.ts` `definePrismaConfig`/`ormConfig`; `contract`; `migrations.dir`; `output`. (not re-run)
- [x] Prisma-8 pins `prisma@^8.0.0-rc.34`, `@prisma/orm-postgres@^8.0.0-rc.24`; Prisma-7 retained. (no package change by doc-writer; verify `node_modules`)
- [x] `prisma contract emit` → `prisma/generated`; no `prisma generate`. (not re-run in doc pass)
- [ ] Remove Prisma-7 packages after full parity + approval. **not done.**

### Phase 2 — runtime parity
- [x] `lib/prisma.ts` dual runtime; `prisma8`/`db8`; `postgres({contract, pg, middleware, log})`; `contractFromJson`.
- [x] `lib/db-guard.ts` shared Prisma-free core; `createDbGuardMiddleware`; `guardPool`; `guardQueryable`.
- [x] Preserve ops/IST, `createMany`=1, `DB_WRITE_BUDGET`, breaker, timeout, `P2002`→`23505`, `isBenignUniqueConflict`, `PRISMA_QUERY_LOG`, `observeDb*`, URL selection, singleton. **not full parity; not tested.**
- [x] `lib/db-utils.ts` Prisma-7 + Prisma-8 shapes (`DRIVER.*`, `BUDGET.TIME_EXCEEDED`, `sqlState`, `23505`, `57014`, `P6003`); `P2021`/`P2025` not remapped in `lib/db-utils.ts`.
- [x] `lib/otel.ts` still `@prisma/instrumentation@7.10.1`. **no OTel parity.**
- [x] `withAccelerateCache` no-op; `ACCELERATE_CACHE_TTL` pass-through. **no Accelerate-cache parity.**
- [ ] Full OTel + cache parity. **not done.**

### Phase 3 — call-site migration
- [x] Per-file `prisma.<model>` → `db8.orm.public.<Model>`; tests stay green; no shared-file parallel; no test weakening. **partial.**
- [x] `lib/db-raw.ts` reviewed raw lane; `lib/json-types.ts`. **no `$queryRawUnsafe`.**
- [ ] Migrate remaining `prisma.<model>`, raw, `$transaction`, `withAccelerate*`, direct `@prisma/client`, `prisma/seed.ts`, scripts, Jest mocks. **not done.**

### Phase 4 — workflow/build/Netlify
- [x] `prisma contract emit` + `prisma db migrate`; `postinstall` `prisma contract emit`. no `prisma generate`/`migrate deploy`.
- [ ] Netlify `prisma db migrate` **not** added (P1001). `prisma db update` prod **not**. **not done.**

### Phase 5 — cleanup (gated)
- [ ] Remove Prisma-7 packages; no dual runtime. **not done.**

### Phase 6 — stabilization
- [ ] Full verification matrix + release notes + session memory. **not done in doc pass.**

## 8. Testing

**No tested claim in this doc pass.** When run, verify per Plan 44 + `.agents/skills/prisma-8/`:

- `npx tsc --noEmit`; `npm run test` **alone**; `npm run lint`; `npm run quickbuild`.
- `npx prisma contract emit`; `prisma db verify`; raw/transaction tests; no `prisma generate`.
- Existing new suites: `lib/__tests__/db-guard.test.ts`, `lib/__tests__/db-raw.test.ts`, `lib/__tests__/prismaRuntime.test.ts`, updated `lib/__tests__/syncedDataService.test.ts`, `lib/__tests__/intelligenceCache.test.ts`, `lib/__tests__/leader.test.ts`, `lib/__tests__/chartinkScreenerService.test.ts`, `lib/__tests__/dividendCalendarService.test.ts`, `lib/__tests__/historicalPriceSyncService.test.ts`, `lib/__tests__/accelerateProbe.test.ts`. **not re-run here; not claiming green.**
- **No test weakening**; mocks use `db8.orm.public.<Model>`; preserve error contracts; `P2002→23505`.
- Migration tests on **isolated non-prod Docker DB**; `contract emit`, `db sign`, `migration plan`, `db migrate`, `db verify`. **no prod; no `prisma db migrate` Netlify.**

## 9. Rollout & Rollback

**Rollout (gated; not done here).** Freeze unrelated schema. Pin exact tested Prisma-8 versions.
Approve Spec 44 + Plan 44. Non-prod rehearsal DB. `DATABASE_URL`+`DIRECT_URL` direct non-pooled.
Backup/snapshot. `contract emit` → `db sign` → `migration plan` → `db migrate` → `db verify`.
Run full matrix. **Production cutover separate explicit approval. No prod DB touched; no
`prisma db migrate` Netlify; no `prisma db update` prod.** No auto git; no commit/push/PR/merge/deploy.

**Rollback.** Pre-merge: `git revert` on `feature/prisma-8-upgrade`; restore `package.json`/lockfile.
Runtime transitional: keep `prisma`/`db` Prisma-7 export; don't call `db8`. DB rollback via approved
runbook only; restore snapshot + migration ledger; no auto-rollback prod; redeploy prior Prisma-7
build only if schema-compatible. `lib/sqlite.ts` mirror retained. See `.agents/plans/44-prisma-8-upgrade.md`
§Rollback. **No destructive reset/drop.**

## Sources

`.agents/specs/44-prisma-8-upgrade.md`, `.agents/plans/44-prisma-8-upgrade.md`,
`.agents/docs/prisma-8-upgrade.md`, `.agents/docs/prisma-8-call-site-migration.md`,
`.agents/skills/prisma-8/`, `.agents/changelog/versions-v3.64.md`, `.agents/docs/prisma-8-upgrade.md` §11,
`lib/prisma.ts`, `lib/db-guard.ts`, `lib/db-raw.ts`, `lib/db-utils.ts`, `lib/json-types.ts`,
`lib/otel.ts`, `prisma.config.ts`, `prisma/contract.prisma`, `prisma/schema.prisma`,
`prisma/migrations/`, `prisma/generated/`, `lib/sqlite.ts`. **No secrets; no `.env*`. Not tested in this doc pass.**
