# Session decisions — 2026-12-11-72df774a

## Incident
- Post-merge of PR #183 (`72df774`), Netlify production + preview logs show mass `53300` DB errors 02:57–03:05 UTC-ish (local prefix), still live in admin check at 03:04–03:05.

## Exact errors (verbatim keys)
- `remaining connection slots are reserved for roles with the SUPERUSER attribute` — server `max_connections` exhausted.
- `too many connections for role "prisma_migration"` (SQLSTATE `53300`, `InitPostgres`, `postinit.c:976`) — role `CONNECTION LIMIT` exhausted; new backend refused at connection setup, not a slow query.
- `SqlConnectionError: Connection terminated due to connection timeout` from `pg-pool` `#checkOut` — pool slot wait timed out.
- `CONTRACT.SIGNATURE_READ_FAILED` — Prisma 8 contract verification cannot read DB.
- `SQLite: failed to sync <table>` ×~20; partial mirror `totalRows=2343` vs full `3117`.
- Separate: Prisma Cloud check `HostedStateBootstrapError` (no deploy state but existing `Tradenext` DB) — not Netlify; Netlify `Deploy` workflow passed.

## Code trace / root cause
- `lib/prisma.ts:122-134` — `guardPool(new Pool({ connectionString: databaseUrl, max: 5, min: 1, ... }))` created per lambda instance.
- `lib/db/server.ts:6-13` — second `pg.Pool({ max: 5, min: 0 })` imported by `companyService` / `ingestService`.
- `instrumentation.ts:21-160` — on EVERY instance: three leader watchdogs, intelligence cache restore, SQLite init/sync, ops persistence, write-behind flush, price flush timer — all DB-touching at boot.
- `leader.ts:38-49` — three watchdog claim/standby loops.
- **CORRECTION (user, 2026-12-11):** runtime `DATABASE_URL` is ALREADY pooled; `DIRECT_URL` is proper. Grep confirms `DIRECT_URL` is used only in `prisma.config.ts` (DDL) and one-off scripts (`cleanup-remote-db.ts`, `backfill-corporate-actions-prod.ts`), never in runtime `lib/` or `app/`. The earlier direct-URL hypothesis is retracted.
- ~30 instances × up to 10 pool slots + boot queries > pooled endpoint's backend capacity / role limit and server `max_connections`.

## Hypothesis (corrected)
Connection exhaustion is caused by per-instance pg pools (max 5 × 2 modules, `min: 1` in `lib/prisma.ts`) opening through a pooled endpoint that still has a finite backend connection pool. The pooled URL authenticates as `prisma_migration`, hence the role-named 53300s. Cap per-instance pools on Netlify; no env change needed.

## Decisions / scope
- User chose: implement serverless pool cap; user will handle Netlify runtime env change (guided separately).
- Branch: `fix/serverless-db-pool-cap` from `main`.
- Reuse `lib/netlify.ts isNetlifyRuntime()` — no new detection logic.
- Serverless pool: `max: 2` (override via `PRISMA_DB_POOL_MAX`), `min: 0`; keep local/dev `max: 5`, `min: 1`; keep idle/connection/statement/query timeouts unchanged.
- No `.env*`, schema, package, prod, DB writes, commit, push, PR, merge, or deploy. No nested subagents.
- Out of scope: gating boot DB work, Prisma Cloud state fix, env value changes.


## Schedule reconciliation - 2026-12-11
- Source schedule already correct: RECOMMENDATION_CRON_EXPR=30 4 * * 1-5; SYSTEM_CRON_TIMEZONE=UTC; 04:30 UTC = 10:00 AM IST.
- User chose only correct schedule; keep catchUpMissedCronJobs and ensureDailyRecommendationRan late catch-up intact.
- Verified code defect: syncCronJobs early-returns on matching expression and omits timezone comparison; rescheduling cannot correct timezone drift.
- Prior repo session evidence: Daily Recommendations Scheduled at 12:16 was cron boot catch-up recovering overdue nextRun; registered expression already 30 4 * * 1-5.
- Production Prisma read-only approval expired undecided; no production query or write performed.


## Scheduler timezone rescheduling - implementation + verification
- `lib/services/worker/cron-daemon.ts` `syncCronJobs()` `RegisteredTask` stores `timezone`. Existing job unchanged only when BOTH expression and timezone match; otherwise `task.destroy()` + re-schedule corrected expression/timezone.
- Timezone source preserved: per-job `config.timezone`, default `DEFAULT_TIMEZONE="UTC"`; system-managed non-UTC warning unchanged. No schedule value change; Daily Recommendations `RECOMMENDATION_CRON_EXPR="30 4 * * 1-5"`, `SYSTEM_CRON_TIMEZONE="UTC"`, `04:30 UTC` = `10:00 AM IST`, Mon-Fri.
- No change `catchUpMissedCronJobs`, `ensureDailyRecommendationRan`, `spawnDueCronJob`, `RECOMMENDATION_CRON_NAME`, worker, SQLite, API, telegram. Late catch-up remains; can cause non-morning delivery; user chose only schedule correction.
- Regression test `lib/__tests__/cron-daemon.test.ts` `re-registers when schedule timezone changes even when expression unchanged`; observed RED `length 1`, then GREEN. Test uses same `30 4 * * 1-5`, `Asia/Kolkata` → `UTC`, asserts destroy + two registrations + timezone options.
- Full verification run in session: `npm run test` **146/146 suites; 2118 passed +4 skipped; 0 failed**; `npx tsc --noEmit` clean; `npm run lint` **0 errors** existing warnings only; `npm run quickbuild` **198/198**; `git diff --check`. Relevant scheduler tests **57 passed**.
- No production check: `outbound_notifications`, `cron_jobs`, `worker_tasks` NOT queried; Prisma read-only approval expired undecided; production schedule drift NOT verified; production triggering NOT verified. No production schedule correction.
- No schema/package/env/prod; no API/OpenAPI. No auto git. Prior production read approval request did not result in queried production data; no approval invented.

## Decision Engine + notification table scope check - blocked on clarification + approval
- User request: `continue implementing decision engine and the notification table`. No implementation in this checkpoint.
- Two meanings verified in repo: (1) Spec 16 DRAFT `16-decision-engine` provider-agnostic choice/score/noul + Laya/Jev + confidence routing + admin/POC; `lib/services/decision` contains older deterministic `analyzeStock`, no verified callers; no `@typesafe-ai/sdk`, no `DECISION_PROVIDER`, no `Laya`, no provider wiring; (2) **Decision Engine Tuning** investigation for production Daily + Swing; previously selected **Phase C + manual tuning** + auto-tune objective hit rate + return + safe bounds + visual analytics/sensitivity; **Spec 50 capability/spec/plan not created or approved**; likely `Secret.metadata`, but only after OPEN QUESTIONS resolved.
- Notification table verified: `OutboundNotification` `outbound_notifications`; fields `id`,`createdAt`,`updatedAt`,`sentAt`,`deliveredAt`,`channel`,`chatId`,`recipientType`,`recipientId`,`notificationType`,`title`,`message`,`messagePreview`,`status`,`error`,`attemptCount`,`lastAttemptAt`,`source`,`triggeredBy`,`batchId`,`parentId`,`metadata`,`cancelledAt`,`cancelledBy`; indexes incl `recipientId`,`chatId`,`notificationType`,`createdAt`. `recordOutboundNotification` + `recordOutboundNotifications`; admin `/admin/utils/notifications` + `GET/PATCH /api/admin/notifications`. No separate `userId`; `recipientId` holds numeric user IDs where known as strings, not always. `recipientId='chat'`/chat IDs/broadcast fallbacks possible; `metadata.subscriberUserId` where broadcast. Existing types incl `daily_recommendations`, `daily_recommendations_ai_unavailable`, `swing_recommendations`, `telegram_alert`, `alert_channel_telegram`, `alert_direct_telegram`, `admin_telegram_broadcast`, `admin_announcement`, `admin_notification`, `telegram_bot_reply`, `telegram_broadcast`, `telegram_test_message`, `system_notification`, `user_notification`.
- Notification gaps not implemented: strict canonical `userId` FK/alias; type-group mapping (daily/swing/other/alert/admin); verified actual rows; verified coverage timing; confidence formatting (separate verified raw floats in recommendationBroadcast) not in scope.
- Hard gates: repo `.agents/rules/spec-driven-development` + checklist; orchestrator `product-capability` → `spec-driven-development` → `writing-plans`; human-approved capability + spec + plan; no invented product truth; OPEN QUESTIONS block; no schema/package/env/prod without explicit permission; no nested; no auto git.
- Source schedule truth: Daily Recommendations 10 AM IST correction already implemented for scheduler `syncCronJobs`, unrelated to Decision Engine.

## Decision Engine Tuning + notification gaps - Spec 50 capability DRAFT
- User selected `Decision Tuning + notification gaps`, i.e. production Daily + Swing Decision Engine Tuning + verify existing notification table + conditional gaps; **not** Spec16; **not** implementation approval.
- Created `.agents/specs/50-decision-engine-tuning-capability.md`, `CAPABILITY` / `CONSTRAINTS` / `IMPLEMENTATION CONTRACT` / `NON-GOALS` / `OPEN QUESTIONS` / `HANDOFF`. **DRAFT**, `needs product clarification first`; human approval required before `.agents/specs/50-decision-engine-tuning.md`; `.agents/plans/50-decision-engine-tuning.md` only after capability + spec approval.
- `product-capability` loaded. `spec-driven-development` **skill unavailable**; read repo `.agents/rules/spec-driven-development.md`. `writing-plans` not invoked; no spec/plan claimed. `brainstorming` loaded.
- Scope recommendation recorded: **Phase B read-only analytics + sensitivity → Phase C runtime manual tuning**, conflict noted user selected Phase C + manual tuning; later full auto-tune separate. Candidate persistence `Secret.metadata`, `paramSetId`, safe bounds, versioning, audit, rollback, baseline + holdout + min sample + objective hit rate + return all **OPEN**, not asserted.
- Notification findings recorded in capability: no duplicate; existing `OutboundNotification`; `userId` absent; `recipientId`,`recipientType`,`chatId`,`metadata.subscriberUserId`; type grouping not built; conditional no-schema `userId` alias + type-group mapping vs schema-required `userId` FK + backfill + SQLite/mirror + admin filters; exact `notificationType`s + actual rows + product decision blocked; other possible `notificationType='decision_engine_tuning'` not invented.
- No source/test change; no schema/package/env/prod; no production reads/writes; no tested claims; no auto git.

## Approval + phase-order checkpoint
- **Phase order selected:** user `continue B to C`, then `approved`. Final interpretation of `continue B to C`: **Phase B read-only analytics + sensitivity → Phase C runtime manual tuning**. Full auto-tune deferred.
- **Approval checkpoint:** `approved` received but **not recorded as capability approval** while `OPEN QUESTIONS` non-empty; no approved `.agents/specs/50-decision-engine-tuning.md`; no approved `.agents/plans/50-decision-engine-tuning.md`. Must clarify **capability approval vs spec approval vs plan approval** + remaining answers; cannot infer.
- Correction to earlier checkpoint: `spec-driven-development` skill **was subsequently added + verified**; `.agents/specs/50...` exists as DRAFT, not approved. Phase C-only was earlier preference; latest explicit phase order **B→C** supersedes it.
- **Narrowed offer:** Phase B-Lite read-only aggregate hit rate + return for Daily + Swing + current params read-only; no per-param sensitivity, per-version claims, Phase C tuning, schema; requires narrowed capability + spec + plan + approval. Full B→C needs `paramSetId`, evaluation definitions, safe bounds, `Secret.metadata`, rollback, notification scope + remaining `OPEN QUESTIONS`.
- No implementation; no source/test change; no schema/package/env/prod; no auto git.

## Requested rendering checkpoint
- User: `start implementations as per guideline`, `make the confing and tuning page as select, slidder, input and chart based`.
- Cannot start implementation: capability + spec + plan not human-approved; `OPEN QUESTIONS` non-empty. Rendering preferences don't invent params, bounds, eval, schema, data source, chart type, routes, rollback, permissions.
- Spec50 `Admin UX` updated `[control types requested]`: separate config + tuning page; **`select`, `slider`, numeric `input`, `chart`**; chart sensitivity + performance; sync + validation + accessibility + disabled/insufficient-data; no param keys invented. Added `Requested rendering + interaction`.
- User says page name `confing`; canonical spelling used **config + tuning page**. No route created.
