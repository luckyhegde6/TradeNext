---
handoff_version: "1.1"
session_id: "sess-20261207-prisma8-cutover"
agent: "orchestrator"
timestamp: "2026-12-07"
status: "in_progress"
priority: "high"
checkpoint: "prisma8-cutover-local-verified-commit-pending"
branch: "feature/prisma-8-upgrade"
---

## Live Resume — 2026-12-07 Prisma 8 cutover (local only)

- `lib/prisma.ts`: one runtime; `prisma`/`db`/default = `db8`. Prisma 7 packages removed.
- All call sites ported to `db8.orm.public.<Model>` (6 parallel subagent streams + orchestrator reconciliation).
- Verified on Docker PG16.16: `db verify` pass · `migration status` up to date · seed OK · `tsc` clean · Jest **139/139 (2066 pass / 4 skip)** · lint 0 errors · quickbuild 198/198.
- Not done: production cutover (needs separate approval), full parity audit (OTel/cache/error remap/`null→HOLD`/`runInChunks`), Playwright + Netlify preview re-run.
- Next: commit docs, push branch, update PR #179 (no merge/deploy).

# Live Resume — **2026-12-01 worker/cron durability v3.62.1 committed `5033ebb`** (not pushed/deployed; see `.agents/sessions/2026-12-01-worker-durability/`; Spec42/fencing/chunking + S0 pending)

---
previous_session_id: "sess-20261129-spec43-44-reconsideration-todo-reset-pr169"
# Live Resume — OpenRouter integration hardening (v3.63.0) + prior contexts

## Current session (2026-11-30) — OpenRouter hardening
- Four approved workstreams from live docs/API audit: model catalog refreshed (default `openrouter/free` per user decision), screener tool prompt/route fixed, `session_id` + real OpenRouter usage/generation audit, opt-in reasoning/server-tools/JSON-healing flags. Spec + plan 45.
- OpenRouter MCP added globally per official guide; status `needs authentication` — user must run `/mcps` → openrouter → Authenticate.
- Verified: tsc clean · Jest 131/131 (1978+4) · lint 0 errors · quickbuild 198/198 · live default call 429 not 404. Commits `ca35855`, `9c35f42`, `090d2c1`, `bf1c75c`.
- Shipped: docs + push + **PR #173** (stacked on #172). Next: merge/deploy user-controlled; user must authenticate OpenRouter MCP via `/mcps`; account has no credits — leave billable web tools off until funded.

## Prior — Admin AI UX audit/fixes (v3.62.0) + PR #169/#170

## Current session (2026-11-30) — admin AI Agents + AI Monitoring
- **Headed Playwright audit** (admin, Chromium, 1440×900 + 375px) found: AI Monitoring called removed `/api/admin/decision/monitoring` → 4× 404 → no stats/tabs + raw 404 HTML in error banner; double-highlighted admin sidebar; wrong "Admin Utils" breadcrumb; stale model copy; duplicate `<main>` landmark; skeleton flash on 30s refresh (CLS ~0.10, deferred in TODO).
- **Fixed** in `app/admin/utils/ai-monitoring/page.tsx`, `app/admin/layout.tsx`, `app/admin/utils/layout.tsx`, `app/admin/ai/page.tsx`; TODO audit section + session `.agents/sessions/2026-11-30-admin-ai-audit/`.
- **Verified:** headed after = 0 console errors / 0 HTTP 4xx / `MAIN_LANDMARKS=1` / mobile overflow 0 / 2 passed; tsc clean; Jest 127/127 (1965+4); lint 0 errors; quickbuild 198/198. Dev server started for audit and killed after.
- **Shipped:** commit `85c3820` + pushed + **PR #172** (pre-commit gates green). **Next:** merge/deploy user-controlled.
- **Merge 2026-12-02:** `origin/main` (v3.61.5) merged in; conflicts were doc-only; see below.

## Merged from main (2026-11-30) — AI analysis "Request failed (500)" (v3.61.5, `fix/ai-analysis-fallback-500`, PR #171)
- **RCA:** `directPrompt()` never throws — OpenRouter 429/404/402 return `"AI request failed (HTTP nnn)…"` sentinel strings. `getInvestmentIntelligence()` accepted the 429 string as AI content, `break`ed the fallback chain, then the simplified retry called `directPrompt(simplifiedPrompt)` with no config → global default model → 404 ZDR → `status:"failed"` → 500. Secondary: `modelFallbackChain()` no primary; parser default-fills `{"error":…}` into a fake analysis.
- **Fix:** `lib/services/ai/intelligence.ts` + `lib/services/ai/intelligence-prompt.ts`; NEW `lib/__tests__/intelligenceFallback.test.ts` (6, TDD RED→GREEN); NEW `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md` (user-requested reusable flow).
- **Verified:** targeted 42/42 · full Jest 128 suites / 1971 pass / 4 skip / 0 fail · tsc clean · lint 0 errors / 89 warnings · quickbuild 198/198 · doc-size OK · live OpenRouter sentinel smoke. No schema/env/packages; no merge/deploy.
- **Shipped:** commit `28a1dad` + pushed + **PR #171** (pre-commit gates green). **Next:** merge/deploy remain user-controlled; verify prod AI analysis for a previously failing symbol after deploy. Docs v3.61.5 + Lesson 178 + session `.agents/sessions/2026-11-30-ad75661/`.

## Prior — Spec 43/44 reconsideration + session-TODO reset + Playwright headed verification (PR #169) + Prisma P1001 + lint cleanup (PR #170)

> Branch: `fix/prisma-p1001-netlify-build` (from `origin/main`). Previous PR #169 context retained. **Fix Netlify P1001; no app code/schema/packages/env change; no DB migration; no merge/deploy.**

## What this session did
1. **Reconsidered Spec 43** (`.agents/specs/43-prediction-targets-analysis-mode.md` + plan 43) against repo + git → **DONE / closed**. Merged PR #156 (`6343f53`, `git merge-base --is-ancestor` true); `analysisMode` `"AI Targets"|"Prediction Targets"` in `prisma/schema.prisma` (DailyRecommendationStock / RecommendationTracker / SwingSignal) + SQLite mirror + push sinks; migration `*_add_analysis_mode*`; propagation; no `"AI targets off"` in `app/`; no-HOLD directional daily fallback; swing auto-prediction; per-stock mode; bounded perf backfill; Swing `LONG→BUY`/`SHORT→SELL`/`OBSERVE→HOLD`. Only **stale tracking** corrected.
2. **Reconsidered Spec 44** (`.agents/specs/44-prisma-8-upgrade.md` + plan 44) → **PLANNING DONE, IMPLEMENTATION GATED**. Prisma **8.0.0-rc.34**; no runtime/schema/dependency code; actual Prisma `^7.10.1`/installed `7.10.1`; blocked on human approval + Option A vs B + non-prod rehearsal + freeze + no prod changes/installs/migrations + PR-only. Phase 0 analysis-only. Spec 44 ≠ TypeScript.
3. **Reconsidered + updated session TODOs** `.agents/session-todos.md` (accurate current + carried-forward; contradictions removed; blocked items preserved) + `TODO.md` (Spec 43→done; `waitUntil:'commit'`→done; commit `7efa5d9`).
4. **Playwright headed check** on clean dev server: `npx playwright test --headed --project=chromium --project=chromium-logged-out --project=Mobile*` → **36 passed / 8 skipped / 0 failed**; `advanced-screener` re-runs green. (Earlier full-suite flaky under churned server + my own double-started server; clean re-run green.)
5. **Verified locally:** `npx tsc --noEmit` clean · `npm run test` **127/127 (1965+4)** · `npm run quickbuild` **198/198** · doc-size **OK**. **`npm run lint` 0 errors / 89 warnings exit 0**.
6. **Corrected version drift:** Prisma badge `7.9.1→7.10.1`; **TypeScript `5.9.3→7.0.2`** (package `typescript ^7.0.2`, installed 7.0.2; `npx tsc` clean).

## Finding (not introduced by this session)
- `npm run lint` fails: `typescript-eslint@8.74.0 does not support TS 7.0`. package.json `overrides` pin TS `5.9.3` for `typescript-eslint`/`@typescript-eslint/*`/`ts-api-utils`, but installed `node_modules` isn't reconciled; fix = permission-gated `npm ci` OR separate dependency change (pin TS to supported major / upgrade typescript-eslint). **Package install requires explicit user permission.** Lesson 176.
- Repo `HANDOFF.md` / previous `latest.md` / `TODO.md` / session-todos had stale Spec 42/43/44 + pre-merge + `WORKER_DISPATCH_SECRET` (removed v3.60.0) notes. Cleaned.

## Not done / blocked (carried forward — not dropped)
- Spec 44 implementation (gated). Prisma MCP production-write approvals expired; prod pooled-TCP `DATABASE_URL` swap + Netlify deploy (user). Prod 500 recovery needs v3.60.0 deploy (user). S2 Prisma-Remote prod read-only diagnostics (approval). AI Analysis root cause needs exact log window. Pre-existing UI/UX audit items in `TODO.md`. `npm run lint` (pre-existing TS7). **No merge/deploy; no `npm ci`; no package installs; no schema changes; no `.env` changes.**

## Resume from
`.agents/session-todos.md`, `.agents/changelog/versions-v3.61.md`, `.agents/CHANGELOG.md`, `TODO.md`, `Primer.md`, `agent-memory.md`, `Lessons.md` (Lesson 176), `HANDOFF.md`. Branch `feature/spec43-44-auth-otp-perf`, PR #169.

---

## Current session — ECC tested skill import + Prisma-8 honest tracking

### Active
- Starting recommended first candidate `ecc-conventions` per `writing-skills`: no batch; RED pressure scenario WITHOUT skill first; then minimal `.agents/skills/ecc-conventions/SKILL.md`; GREEN with skill; REFACTOR; update `.agents/AGENT-SKILL-MATRIX.md`, `.agents/agents/*`, `.opencode/opencode.json`, `docs-workflow`; stop before next skill. Orchestrator only; implementation dispatched to specialist. Full ECC list recorded; required subset/added list noted; not claiming all 51 imported.
- Prisma-8 remains honestly constrained: no-Prisma-7 `@prisma/orm-postgres`, `prisma contract emit`, `prisma db update` / `migration plan` + `db migrate` + `db verify`, local Docker, tests 1-by-1; `.prisma/client/default` can't exist without `@prisma/client` + `prisma generate`, removed in Prisma-8; no schema/DB/prod; no PR merge; not claiming no-Prisma-7 + all-tests-green.

### Dispatched
- `writing-skills` loaded.
- Tier probe: `subagent` `explore` read-only `Probe Tier A read-only`, sessionID `ses_dbcfaef00ffexkHKRFNdISjMyS`. Timeout budget 120s recorded before dispatch. Outcome `completed`: subagent ran read-only but could not read repo `F:\Local_git\TradeNext\.agents\skills\writing-skills\SKILL.md` (no repo `writing-skills` dir/SKILL.md; checked `.agents/skills` + glob `**/writing-skills*`); `writing-skills` is available via skill tool at `C:\Users\lucky\.cache\opencode\npm\git-superpowers-0958a5557860\1795561446821\node_modules\superpowers\skills\writing-skills`, not repo `.agents/skills`. Tier A confirmed by completed read-only probe; not provider-blocked; target path was wrong. No retry; Tier B fallback not used.
- `ecc-conventions` prior `tdd` `Tested import ecc-conventions`, sessionID `ses_dbcfa27a8ffeRoU0KpGwojnxhL`. Timeout budget 600s recorded. Completed blocker: cannot verify; `writing-skills` RED requires subagent no-guidance control but `subagent` returned verbatim `Subagent depth limit reached (1). Increase "experimental.subagent_depth" to allow nested subagents.`; no RED/GREEN/REFACTOR; no changes; did not modify `experimental.subagent_depth`.
- `ecc-conventions` corrected no-TDD copy + refactor: `subagent` `general` `Copy refactor ecc-conventions`, sessionID `ses_dbcf56eb5ffeoHaTZn3Dp9LuX0`. Timeout budget 600s recorded. No nested subagents; `writing-skills` agent best practices + `sequential-thinking` + `filesystem` + `memory`; source `C:\Users\lucky\AppData\Local\Temp\opencode\ecc\.agents\skills\ecc-conventions`; output `.agents/skills/ecc-conventions/SKILL.md`; no other skill; update `.agents/AGENT-SKILL-MATRIX.md`, proper agents, `.opencode/opencode.json`, `docs-workflow`, subagent orchestration, integration workflows, automations; no `experimental.subagent_depth`; no commits/push/PR; no schema/package/env/prod; not claim tested.

### Blocked
- `writing-skills` Iron Law requires observed failing test first; user correction says NOT TDD; proceeding no-TDD copy+refactor but not claiming tested. Prior `tdd` blocked on `experimental.subagent_depth`; no change; no-guidance control unavailable. Writing-skills not repo `.agents/skills/writing-skills`; loaded via skill tool. Prisma-8 CI `.prisma/client/default`, `@prisma/client`+`prisma generate` removed in Prisma-8, API incompatibility; no DB migration/prod; no PR merge. `ecc-conventions` not verified until `general` reports; no overlapping dispatch; current `general` pending. `writing-skills` conflict noted; latest user correction honored.

### `ecc-conventions` available + parallel other tasks
- `ecc-conventions` skill available + loaded `.agents/skills/ecc-conventions/SKILL.md`; adapted TradeNext; no TDD requirement; not claim tested; no nested; no `experimental.subagent_depth`.
- User requested spin subagents for other tasks in parallel. `dispatching-parallel-agents` loaded.
- Disjoint disjoint streams, no shared file:
  1. `doc-writer` `Update orchestration workflows` `ses_dbcefb6deffemOsp3ponDxNkE2`, timeout 600s: `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/commands/orchestrate.md`, `.agents/handoffs/flow/agent-to-agent.md`.
  2. `integrator` `Update integration workflows` `ses_dbcefb6dcffe6lIcaZo1ql6rhd`, timeout 600s: `.agents/agents/integrator.md`.
  3. `devops` `Update automations hooks` `ses_dbcefb6d6ffeGumt7SgW1hS4HY`, timeout 600s: `.agents/handoffs`? no; `.agents/hooks/README.md`.
  4. `doc-writer` `Update docs wiring` `ses_dbcefb6d3ffevDDYnnp0BuT90O`, timeout 600s: `.agents/AGENT-SKILL-MATRIX.md`, `.opencode/opencode.json`, `.agents/skills/docs-workflow/SKILL.md`.
- `devops` `Update automations hooks` completed `.agents/hooks/README.md` added ECC Conventions for Automations/Hooks; docs-only verified `git diff`; no hook runtime validation; no hook created; no scheduled automation; no tested claim. `general` `Copy refactor ecc-conventions` completed `.agents/skills/ecc-conventions/SKILL.md` + matrix + proper agents + `.opencode/opencode.json` + docs-workflow + orchestration + integration + automations; not tested; no `experimental.subagent_depth`; no schema/package/env/prod; no commits. NOTE concurrent working-tree changes + parallel streams share some files; reconcile before any commit. `doc-writer` `Update orchestration workflows` completed disjoint 4-file orchestration update `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/commands/orchestrate.md`, `.agents/handoffs/flow/agent-to-agent.md`; `ecc-conventions`; Tier A/B; no shared file parallel; timeout; closed outcomes; no nested; no `experimental.subagent_depth`; no auto git; no schema/package/env/prod; not tested. `doc-writer` `Update docs wiring` completed `.agents/AGENT-SKILL-MATRIX.md`, `.agents/skills/docs-workflow/SKILL.md`; no `.opencode/opencode.json` edit by this stream; `ecc-conventions` auto-discovered; no duplicate; no `experimental.subagent_depth`; valid JSON check; not tested; concurrent conflict risk; `review`/`tdd`/`plan` `Skill` enablement not done. `integrator` `Update integration workflows` completed `.agents/agents/integrator.md`; `ecc-conventions` API contract → service → DB; zod; Prisma; UI types; no routes calling routes; no schema without permission; regression + verify honest; no prod/package/env; referenced matrix/docs/agent-to-agent without editing; not tested. Other streams pending; no sleep/poll.
- Outcomes pending background-result; no sleep/poll; no overlapping duplicate; no auto commit/push/PR; no schema/package/env/prod; not claim tested.

### Prisma 7→8 migration subagents (read-only planning)
- `prisma-8` loaded. No `prisma-upgrade-v7` misuse. No `prisma contract emit`, `prisma skills sync`, `prisma db update`, `migration plan`, `db migrate`, `db verify`, `prisma generate`, package installs, schema changes, `.env`, DB/prod, reset/drop, no PR merge. Human approval required for any actual package/schema/DB changes. `prisma-8` preconditions must be verified; `.prisma/client/default`/`@prisma/client`/`prisma generate` removed in Prisma-8 facts only after evidence; not claim tested.
- Parallel disjoint read-only:
  1. `explore` `Prisma8 preflight inventory` `ses_dbced92d7ffehlmhNu4E3cpmY4`, timeout 600s.
  2. `explore` `Prisma7 ORM usage inventory` `ses_dbced92d6ffeBUYSyfqDs1AtBF`, timeout 600s.
  3. `explore` `Prisma contract migration inventory` `ses_dbced92caffeCaKuR4lPA1fto1`, timeout 600s.
  4. `explore` `Prisma verification build inventory` `ses_dbced92c9ffed8lyxovSnWZeeU`, timeout 600s.
  5. `explore` `Prisma8 repo planning state` `ses_dbced92c8ffeqZcillpO6qMTQk`, timeout 600s.
- `explore` `Prisma8 preflight inventory` completed read-only: NOT pure Prisma 8; hybrid Prisma7+Prisma8; `prisma-8` precondition1 fails runtime `schema.prisma`+`@prisma/client` v7; precondition2 passes `@prisma/orm-postgres` `8.0.0-rc.24` vs skill `8.0.0-rc.24`; precondition3 partial `contract.json`/`contract.d.ts` in `prisma/generated`, not next to source, freshness unverified; `prisma7Schema('prisma/schema.prisma')`; `schema.prisma` `prisma-client-js`; `@prisma/client` `7.10.1`, `@prisma/adapter-pg` `7.10.1`, `@prisma/extension-accelerate` `3.0.1`, `@prisma/instrumentation` `7.10.1`, `@prisma/orm-postgres` `^8.0.0-rc.24`, `prisma` `8.0.0-rc.34`; `npx prisma@7.10.1 studio`, no `npx prisma@7`; `lib/prisma.ts` `$extends`/`$allOperations`/`PrismaPg`/`withAccelerate`, `lib/otel` `PrismaInstrumentation`; command drift `prisma generate`/`migrate deploy`/`validate`/`migrate status`; stale docs; Context7 checked no indexed `8.0.0-rc.24`; no commands/edits/DB/package/env/prod; not tested. `explore` `Prisma contract migration inventory` completed read-only: partial `prisma-8` preconditions; not pure Prisma8; `definePrismaConfig` + `ormConfig`, but `prisma/config`, `@prisma/orm-postgres`, mixed `@prisma/client` v7 + Prisma8; `prisma7Schema('prisma/schema.prisma')`; no `contract.prisma`/`contract.ts`; `contract.json`/`contract.d.ts` `prisma/generated`, freshness unverified; `output=prisma/generated`; `migrations.dir=prisma/migrations`; Prisma7 `migration.sql`; no Prisma8 `migration.json`/`ops.json`/`migration.ts`, no `migrations/app`, no snapshots, no `db` ref; `_prisma_migrations` unknown; `prisma_contract.marker` unknown; `DATABASE_URL`+`DIRECT_URL` direct DDL, pooled/Accelerate not DDL, P1001; `P3005`; no `_prisma_migrations` in SQLite; `lib/sqlite` separate `sql.js`; `P1001` Netlify build no `prisma db migrate`; `netlify` `prisma contract emit`+preserve+quickbuild; conflicting package `build`; safe `prisma skills sync`→`prisma contract emit`→either `prisma db update --dry-run`→`prisma db update` disposable OR `prisma migration plan`→review→`prisma db migrate` production→`prisma db verify`; no reset/drop; no commands/edits/DB/package/env/prod; not tested. `explore` `Prisma verification build inventory` completed read-only ordered test plan: hybrid inconsistent Prisma8 scaffold + Prisma7 runtime; `@prisma/client` v7 + `@prisma/adapter-pg` + `@prisma/extension-accelerate` + `@prisma/instrumentation` v7 + `@prisma/orm-postgres` rc24 + `prisma` rc34; `prisma7Schema`; not true Prisma8; `prisma generate` removed `CLI.V7_COMMAND`; `prisma contract emit` not `@prisma/client`; committed `prisma/generated`; `.prisma/client/default` + no exported member blockers; `npx tsc`; `check-tsc-baseline 0/0`; `npm run lint`; `npm run test` alone; `npm run quickbuild` vs `npm run build` `prisma db migrate`; `next` `ignoreBuildErrors`; `Cannot find module`; Netlify `@netlify/plugin-nextjs@5.15.8`, `serverExternalPackages`, `outputFileTracingExcludes`, `sql.js`, `semver`, instrumentation, `publish=.next`, P1001 no build-time migrate `DATABASE_URL`+`DIRECT_URL`, `netlify` no `prisma generate`, `P1001`; `check-function-size.mjs` 250MB `.netlify/functions`, `checked===0`, `npx netlify build`, `npx --yes`, plainPG vs Timescale; `check-doc-sizes`; CI quality-gate/tsc/Jest/quickbuild/forbidden; `netlify-function-size`; security Node20 issue; playwright Timescale `prisma db migrate` + `tsx seed`; legacy `deploy.yml` Node20 `publish-dir=./out`; `prisma:studio` v7; `$allOperations`; `P1001/P1000/.../P2024/P2002/P2021/P6003`; Prisma8 dotted `MIGRATION.*` `CONTRACT.*` `CLI.V7_COMMAND` `CLI.CONSENT_*` `DRIVER.NOT_CONNECTED` `RUNTIME.TEMPORAL_UNAVAILABLE`; ordered test plan `npm ci`→`prisma contract emit`→tsc→baseline→lint→test→quickbuild→docs→`npm run build` `prisma db migrate` non-prod approval→`check-function-size`→Netlify→Playwright→CI→`prisma db update`/`migration plan`+`db migrate`+`db verify`/`db sign`→parity; `prisma-8` preconditions not satisfied; Spec44 OptionA gated; `prisma-8` Vite `@internal/vite-plugin-contract-emit`, Next16 no plugin; no commands/edits/DB/package/env/prod; not tested. Other Prisma streams pending; no sleep/poll; reconcile before implementation; no nested.

### SDLC principle
User-stated order: plan → test → implement → review → verify → remember → improve → document → commit → git ops → explain what changed and why. Memory `TradeNext SDLC principle`. No auto-commit/push/PR; commit + git ops only explicit user request; no sensitive/schema/package/env/prod without approval.

---

## doc-writer verification corrections 2026-12-06

Docs-only verification against `package.json`, `prisma.config.ts`, `lib/prisma.ts`, `lib/db-guard.ts`, `lib/db-raw.ts`, `lib/db-utils.ts`, `lib/json-types.ts`. Corrected `@prisma/extension-accelerate` `^3.0.1`, `prisma@^8.0.0-rc.34`, `contract`, `db8.orm.public`, `db8.raw`, `db8.close()`, `P2021`/`P2025` not remapped, P2002+`23505` no rewrite, `lib/prisma.ts` exports, `getMigrationUrl`. No code/API/schema/package/env/prod; no `.env*`; no auto git; no nested; not tested. **Not tested.**

## doc-writer reconciliation 2026-12-06 (docs-only; not tested; no auto git)

**Note:** earlier append-only read-only streams above recorded `prisma7Schema`, no native `contract.prisma`, no `migrations/app`, no `prisma8`, "Prisma-8 contract artifacts emitted but unused at runtime", "Prisma-7 runtime not migrated", etc. Those were accurate at time of writing and are **not rewritten**. Current actual repo on `feature/prisma-8-upgrade` (re-read 2026-12-06): `prisma.config.ts` uses `contract: 'prisma/contract.prisma'` (native PSL; `prisma7Schema` import removed per `## Stream prisma8-migration-baseline`); `prisma/contract.prisma` + `prisma/schema.prisma`; `prisma migrations/app/20261205T1927_baseline` + `refs/db.json` + `snapshots/9377d9db…6d16`; `lib/prisma.ts` exports `prisma8`/`db8` + transitional `prisma`/`db`; `lib/db-guard.ts`,`lib/db-raw.ts`,`lib/json-types.ts`; partial Phase-3; **not pure Prisma 8; not full parity; not production; no tested claim in this doc pass.** Reconciliation: `.agents/session-todos.md` 2026-12-06; `.agents/docs/prisma-8-upgrade.md`; `.agents/changelog/versions-v3.64.md`; `docs/designDoc/ph44-prisma-8-upgrade-design.md`; `.agents/master-todo.md` `## Stream doc-writer-2026-12-06`; `agent-memory.md`; `Primer.md`; `HANDOFF.md`; `TODO.md`. **Not tested.** No code/schema/package/env/prod; no `.env*`; no DB; no auto git; no nested; no `experimental.subagent_depth`.
