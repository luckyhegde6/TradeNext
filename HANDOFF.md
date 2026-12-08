# HANDOFF.md - Agent Orchestration State

> Every agent MUST read this file at session start.

## Current State

### Prisma 8 cutover complete locally (2026-12-07; no production cutover)
- `lib/prisma.ts` exposes ONE runtime: `prisma`/`db`/default = `db8` (`@prisma/orm-postgres@^8.0.0-rc.24`, CLI `prisma@^8.0.0-rc.34`); Prisma 7 packages removed; shared `lib/db-guard.ts`, `lib/db-raw.ts`, `lib/json-types.ts`.
- All call sites ported to `db8.orm.public.<Model>`; `prisma/seed.ts` + scripts on the Prisma 8 runtime; no `@prisma/client` imports remain.
- Local Docker PG16.16 verified: `db verify` pass, `migration status` up to date, seed completes, tsc clean, Jest 139/139 (2066 pass / 4 skip), lint 0 errors / 89 warnings, quickbuild 198/198.
- Production cutover NOT done (separate approval); Playwright and Netlify preview re-run pending.
- Durable serverless worker/cron: scheduled `worker-dispatch` + background `worker-runner-background` restored (5-minute schedule, `WORKER_DISPATCH_SECRET` set in Netlify env, 38 MB bundle) to fix tasks reaped as unclaimed on Netlify; swing auto-generation added on the daemon tick.
- Google Sheets sync is not configured in production (`google_sheets_config` empty) — needs the admin console sheet ID + enabled flag.

### Doc-writer verification corrections (2026-12-06; docs-only; not tested)
- Verified `package.json`, `prisma.config.ts`, `lib/prisma.ts`, `lib/db-guard.ts`, `lib/db-raw.ts`, `lib/db-utils.ts`, `lib/json-types.ts`. Corrected `@prisma/extension-accelerate` `^3.0.1`, `prisma@^8.0.0-rc.34`, `contract`, `db8.orm.public`, `db8.raw`, `db8.close()`, `P2021`/`P2025` not remapped, P2002+`23505` no rewrite, `lib/prisma.ts` exports, `getMigrationUrl`. No code/API/schema/package/env/prod; no `.env*`; no auto git; not tested.
## Current State (2026-12-06 — doc-writer reconciliation; hybrid Prisma-8; no production; not tested)

- **Branch:** `feature/prisma-8-upgrade`. **ORM (Spec 44 in progress, not pure Prisma 8, not production-cutover, no tested claim in this doc pass):** transitional dual runtime `lib/prisma.ts`; Prisma-8 CLI `prisma@^8.0.0-rc.34` + `@prisma/orm-postgres@^8.0.0-rc.24`; Prisma-7 `@prisma/client@^7.10.1`+`@prisma/adapter-pg@^7.10.1`+`@prisma/extension-accelerate@^3.0.1`+`@prisma/instrumentation@^7.10.1` retained; `prisma`/`db` + `prisma8`/`db8`; shared `lib/db-guard.ts`; raw `lib/db-raw.ts`; `lib/json-types.ts`. `prisma.config.ts` `definePrismaConfig`+`ormConfig`, `contract:'prisma/contract.prisma'`, `output:'prisma/generated'`, `migrations.dir:'prisma/migrations'`. Native `prisma/contract.prisma` + `prisma/schema.prisma`; emitted `prisma/generated/contract.{json,d.ts}`; `prisma contract emit`; `prisma db migrate` + `migration plan`/`db sign`/`db verify`; `prisma migrations/app`+`snapshots`+`refs`; no `prisma generate`/`migrate deploy`/`db push`; no `prisma db migrate` Netlify; no prod; no `.env*`. Partial Phase-3 call-site migration; not full parity; not pure; not all tests green.
- **TypeScript:** `5.9.3`. **Docs sweep:** `.agents/docs/prisma-8-upgrade.md`, `.agents/docs/prisma-8-call-site-migration.md`, `.agents/changelog/versions-v3.64.md`, `docs/designDoc/ph44-prisma-8-upgrade-design.md`, `.agents/master-todo.md`, `.agents/session-todos.md`, `agent-memory.md`, `Primer.md`, `Lessons.md`, `TODO.md`, `.agents/handoffs/active/latest.md`. No API/schema/pkg/env change; no merge/deploy; no auto git; no nested; no `experimental.subagent_depth`; no `.opencode/skills`. **Not tested.** Stale `prisma generate`/`migrate deploy`/`prisma7Schema`/no-`contract.prisma` references in historical notes are not rewritten here.
- **Unified memory:** `.agents`, `memory` MCP, `.agents/session-todos`, `.agents/handoffs`, `.agents/sessions`, `agent-memory.md`, `Lessons.md`, `.agents/master-todo.md`; no ECC Memory Vault; no secrets.

```yaml
status: "in_progress"
current_agent: "system"
next_agent: "human"
handoff_version: "1.1"
last_updated: "2026-12-06"
branch: "feature/prisma-8-upgrade"
pr: "https://github.com/luckyhegde6/TradeNext/pull/173"
feature: "v3.63.0 — OpenRouter hardening (spec/plan 45): default model openrouter/free, live-catalog refresh, truthful screener tools, session_id + real usage audit, opt-in server tools/healing/reasoning; OpenRouter MCP added globally (needs /mcps auth). No schema/env/packages; commit+PR requested, no merge/deploy. Merged origin/main (incl. PR #172 v3.62.0 + PR #171 v3.61.5 + PR #170; main incl. merged PR #172) 2026-12-03 + conflict resolution (intelligence.ts: PR #173 sessionId merged onto PR #171 provider-error/quota/parse fallback). Prior: v3.62.0 admin AI UX fixes from headed Playwright audit: AI Monitoring no longer calls removed decision endpoints (404/raw HTML error banner); nav/breadcrumb prefix bugs, nested <main>, stale model copy fixed; silent auto-refresh. TODO audit section + session. No schema/env/packages; commit+PR requested, no merge/deploy. Prior: Spec 43/44 reconsideration + session-TODO reset + Playwright headed verification (docs-only, PR #169). Spec 43 DONE (merged PR #156 6343f53; analysisMode). Spec 44 still GATED (Prisma 8 planning done; no code). Prior on this branch (v3.61.0): OTP login 2.5s bounded writes, startCronDaemon catch, Swing LONG->BUY/SHORT->SELL/OBSERVE->HOLD, AI provider-429 fallback, pooled-TCP DATABASE_URL. Netlify 250MB + Spec42-standalone removal = v3.60.0 on main. No app code/schema/package/env change; no merge/deploy."
```

## Current State (2026-12-01 — worker/cron durability v3.62.1; see `.agents/session-todos.md` + `.agents/changelog/versions-v3.62.md`)

- **Prod = Netlify serverless `tradenext6`** (CLI/MCP verified; corrected earlier "persistent host" premise; `@netlify/plugin-nextjs`; no standalone fns; **no Spec 42**). Scheduled tasks stuck `pending` root cause + SRE analysis; **C1/C2/C3/C4 + `/api/admin/workers/execute` + `worker_status` take cap implemented no-schema**; tsc clean · lint 0 · quickbuild 198/198 · full Jest re-run. **S0 unproven; S2/S3 (Spec42/fencing/chunking) not done; no prod mutation; no commit/deploy.** Lesson 183. `WORKER_DISPATCH_SECRET` not added.

## Current State (reconsidered 2026-11-29; see `.agents/session-todos.md` + `.agents/changelog/versions-v3.61.md` v3.61.1)

- **Spec 43 (`.agents/specs/43-*`, plan 43): DONE.** Merged PR #156 (`6343f53`); `analysisMode` schema/mirror/sinks/propagation; no "AI targets off"; no-HOLD directional fallback; swing auto-prediction; bounded perf backfill; Swing status align. Nothing to re-execute. Stale tracking corrected in `TODO.md`/`session-todos`/`HANDOFF`/`latest.md`.
- **Spec 44 (`.agents/specs/44-*`, plan 44): PLANNING DONE, IMPLEMENTATION GATED.** Prisma `7.10.1` → `8.0.0-rc.34`; no runtime/schema/dependency change; blocked on human approval + Option A vs B + non-prod rehearsal + freeze + no prod changes/installs/migrations + PR-only. Keep Phase 0 analysis-only. (Spec 44 ≠ TypeScript; TS is `7.0.2`.)
- **Spec 42 (durable worker/cron) NOT implemented** in current code — v3.60.0 removed standalone Netlify Scheduled/Background worker chain + `WORKER_DISPATCH_SECRET`; worker/task/cron **in-process on Node.js**. Spec 42 doc remains a draft; old `WORKER_DISPATCH_SECRET`/`feature/spec-42-*` notes are stale.
- **Session TODOs:** reconsidered + rewritten `.agents/session-todos.md`; blocked/carried-forward preserved; PR #169 refreshed; `TODO.md` corrected.
- **No WORKER_DISPATCH_SECRET** required (removed). No prod env change in this session.

## Verification and safety

- `npx tsc --noEmit` **clean** (TS **5.9.3**) · `npm run test` **127/127 (1965 passed + 4 skipped)** · `npm run quickbuild` **198/198** · Playwright **97 passed / 24 skipped / 1 flaky** + `ECONNRESET`/`MissingCSRF` noise · doc-size **OK**. **`npm run lint` 0 errors / 89 warnings** exit 0: `@typescript-eslint` registered; `@typescript-eslint/no-explicit-any` off; `react-hooks/set-state-in-effect` + `react-hooks/immutability` warn; `react-hooks/static-components`/`preserve-manual-memoization`/`refs`/`set-state-in-render`/`purity` + `import/no-default-export` fixed; `eslint --fix`. Lessons 176/177.
- No schema/migration, package or env changes. **No merge or production deployment; user controls merge/deploy.** Commit/push/PR-update on explicit user request (PR #170).
- See `.agents/handoffs/active/latest.md` and `.agents/session-todos.md`.
