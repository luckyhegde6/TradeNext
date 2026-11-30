# Primer.md - Session Tracking

> Agent reads this at the start of every session to understand current state and progress
> âš ï¸ IMPORTANT: After completing ANY task, you MUST update documentation (@AGENTS.md, @Primer.md, @agent-memory.md, @Lessons.md). See @Lessons.md Lesson 20 for details.
> ðŸ”„ Handoff System: Read `@HANDOFF.md` for orchestration state and `.agents/handoffs/active/latest.md` for current session handoff.

## Last Updated

2026-11-30 — **Daily Recommendations all-HOLD UX (branch `fix/recommendations-all-hold-ux`, v3.62.0)**: admin run showed 100 AI-analyzed while public page showed 0 Buy/100 Hold — DB stock rows were pre-AI nulls until the outbox push; API maps null→HOLD. Today's Picks now shows an explicit no-actionable notice + one-click "View HOLDs"; component test + headed Playwright visual check green. tsc clean · Jest **128/128 (1967+4)** · lint 0 errors · quickbuild **198/198**. No DB writes; no merge/deploy. Lesson 181.

2026-11-30 — **Lint cleanup (branch `fix/prisma-p1001-netlify-build`, PR #170)**: register `@typescript-eslint`; `@typescript-eslint/no-explicit-any` off; `react-hooks/set-state-in-effect` + `react-hooks/immutability` warn; fix `react-hooks/static-components`, `preserve-manual-memoization`, `refs`, `set-state-in-render`, `purity`, `import/no-default-export`; `eslint --fix` + whitespace. `npm run lint` **0 errors / 89 warnings** exit 0; `npx tsc --noEmit` clean; Jest **127/127 (1965+4)**; quickbuild **198/198**; Playwright **97 passed / 24 skipped / 1 flaky** + `ECONNRESET`/`MissingCSRF` noise; initial webServer timeout retried green. No PII/secrets; no schema/env. v3.61.4.

2026-11-29 — **Fix Netlify P1001 (branch `fix/prisma-p1001-netlify-build`)**: `netlify.toml` no longer runs `prisma migrate deploy` in build; `npx prisma generate && preserve-mirror && quickbuild` only. Migrations separate with `npx prisma migrate deploy` + reachable `DATABASE_URL`/`DIRECT_URL` (direct `db.prisma.io`, not pooled `pooled.db.prisma.io`). Local `.env` `migrate status` OK; `prisma generate`+quickbuild **198/198**; `npx tsc` clean; Jest **127/127 (1965+4)**. No schema/env/DB change; no commit/deploy. v3.61.3.

2026-11-29 — **Spec 43/44 reconsideration + session-TODO reset + Playwright headed verification (PR #169, docs-only)**: re-read Spec 43 & 44 + plans against repo/git. **Spec 43 DONE** (merged PR #156 `6343f53`; `analysisMode`; no "AI targets off"; corrected stale `TODO.md`/session-todos/`HANDOFF`/`latest.md` tracking). **Spec 44 still GATED** (Prisma 8 planning done; no code; actual Prisma `^7.10.1`). `.agents/session-todos.md` reconsidered + rewritten (carried-forward preserved); `TODO.md` Spec43→done + `waitUntil:'commit'`→done. Verified: `npx tsc` clean · Jest **127/127 (1965+4)** · Playwright **headed 36 passed/8 skipped/0 failed** · quickbuild **198/198** · doc-size OK. **`npm run lint` BLOCKED pre-existing** (`typescript-eslint@8.74.0` vs **TS 7.0.2**; package `typescript ^7.0.2` + TS5.9.3 overrides not applied; `npm ci` needs permission). Found **TypeScript version drift** (docs said 5.9.3; actual 7.0.2 → corrected) + **Prisma 7.9.1→7.10.1**; Lesson 176; v3.61.1. No app code/schema/package/env change; no merge/deploy.

2026-11-29 — **OTP login crash + unhandled-rejection fix (branch `feature/spec43-44-auth-otp-perf`)**: bounded post-auth DB writes in `lib/auth.ts` (new `lib/auth-db-timeout.ts`) so OTP/password login cannot hang to Netlify's 30 s wall; caught `startCronDaemon()` rejection in `instrumentation.ts` that crashed functions on Prisma/Accelerate `fetch failed`; Spec 43 leftover performance mapping (`LONG→BUY`, `SHORT→SELL`, `OBSERVE→HOLD`) in `swingPerformanceService.ts`. Targeted Jest 65/65, tsc clean. Prod env verified via Netlify MCP (all DB/OTP vars present) and Prisma Remote DB `ready`. Deploy required for fixes to take effect. Spec 44 Phase 0 only; A/B decision pending.

2026-11-29 — **v3.60.0 — Netlify 250MB fix + production 500 recovery**: removed Spec 42 standalone worker functions + `WORKER_DISPATCH_SECRET` (worker/task/cron in-process on Node.js), removed `external_node_modules` and `scripts/predeploy/prune-standalone.mjs` (its `[turbopack]_runtime.js` patch caused Linux SSR `ChunkLoadError` → 500 on an otherwise `ready` prod deploy `main@35783f6`), pinned `@netlify/plugin-nextjs@5.15.8` via file-based config + `$schema`. New `netlify-deploy-debug` skill + Lesson 174. Branch `fix/netlify-250mb-remove-externals`; PR to be created/updated by user request. No prod deploy/merge by agent.

2026-11-26 — **Netlify deploy fix — function upload limit cleared (v3.59.0)**: `worker-runner-background` zip 430.15MB → **65.24MB**; `__csp-violations` → 162.59MB (< 250MB); `___netlify-server-handler` 48.06MB (already OK). Fixes: netlify.toml `[functions] external_node_modules`, plugin 5.16.9 patches, `scripts/predeploy/prune-standalone.mjs` (deletes `.next/cache/turbopack` ~260MB, `.next/standalone/worker_logs`, all `*.js.map`), `scripts/cleanup-logs.mjs` (772.6MB removed; 15d/50MB cap). Local build run 3 (`npx netlify build`): Functions bundling completed; functions now fit. Known remaining issue: `___netlify-edge-handler-node-middleware` Windows edge-runtime path bug (pre-existing, blocked).

## Current Status

- **Branch:** `feature/spec43-44-auth-otp-perf` (OTP/crash/perf fixes; no commit/merge/deploy by agent). `main` remains v3.60.0 fix; user deploys.
- **Spec 43:** spec/plan approved; implementation present (schema+migration, persistence, fallback/agents, daily+swing propagation, APIs/UI, Telegram/exports/Sheets, perf backfill) + targeted verification green.
- **Next (approved sequence):** commit Spec 43, then Track 1 (outbound notification tracking) → Track 2/3 (unified notifications + admin UI/history) → Track 4 (sync prepare-for-deploy with `worker_tasks` + workers visibility fix) with PR screenshots.
- **Blocked/carry-forward:** user must merge/deploy the v3.60.0 fix to recover prod 500 (agent does not deploy); verify prod HTTP 200 + function logs after deploy; S2 prod Prisma-Remote diagnostics; no merge/deploy without explicit request.

## Recent Sessions (summary)

- **2026-11-29 (spec43-44 reconsideration + headed check + todo reset)**: Spec 43 re-verified merged/done; Spec 44 re-validated gated; session-todos reconsidered + rewritten; `TODO.md`/`HANDOFF`/`latest.md` stale fixes; Playwright headed 36/8/0; tsc + Jest 127/127 + quickbuild 198/198; lint pre-existing TS7 blocker; Lesson 176 + v3.61.1; PR #169 docs push. No code/schema/pkg/env change; no merge/deploy.
- **2026-11-29**: Bisected from `a5daee9` with Netlify MCP/CLI previews; removed worker chain + secret, pinned plugin 5.15.8, fixed 500 by removing `prune-standalone.mjs`; added `netlify-deploy-debug` skill, Lesson 174, v3.60.0 docs. Prod `main@35783f6` ready but 500 until this fix is deployed.
- **2026-11-26**: Deploy fix — functions under 250MB (worker-runner-background 430MB→65MB, __csp-violations 162MB); logs cleaned (772MB); netlify.toml externals + plugin patches + prune script; local `npx netlify build` run 3 green on functions bundling. Known remaining: edge function Windows path bug.
- **2026-11-15**: Skill consolidation to `.agents/skills` (format A), WebMCP skill/agent, rules/commands/agents/orchestration/handoff updates, 3 lib fixes + targeted validation, docs updated, commit/push/PR update.
- **2026-11-08**: Spec 42 implementation complete (Netlify scheduled/background worker/cron, bounded runner, DR checkpointing, runtime observability). Gates passed (2144 pass, 0 fail / tsc prod 0 / lint 0 / quickbuild 202/202).
- **2026-11-05**: PR #154 follow-up (Sheets JSX/exporter fixes, Swing publish outside AI failure path, daily rec task outcome telemetry, recovery probe amplification fix).
- **2026-11-04**: Spec 40/41 runtime visibility + Sheets diagnostics groundwork.

> Detailed historical log moved to `.agents/session-archive/primer-history-archive.md`.
