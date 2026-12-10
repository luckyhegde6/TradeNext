# Session 2026-12-01-worker-durability — Flow

## Code touched
- `lib/services/leader.ts` — `isLeader(role,{failOpen})`; `watchLeaderRole(role,handlers,{failOpen})`; thread `failOpen`→`acquireLeaderLock`/`renewLeaderLock`. 
- `instrumentation.ts` — `watchLeaderRole("worker",{failOpen:false})`, `watchLeaderRole("cron-daemon",{failOpen:false})`. 
- `app/api/admin/workers/engine/route.ts` — `acquireLeaderLock(...,{failOpen:false})`. 
- `lib/services/worker/worker-engine.ts` — `TASK_TIMEOUT_MS` env (default 240min), `STALE_MS` env, `PENDING_STALE_MS` + stale-pending sweep in `reapStaleWorkerTasks`, `isLeader("worker",{failOpen:false})`. 
- `app/api/admin/workers/execute/route.ts` — admin `auth()` (`requireAdmin`, 401), atomic `updateMany({id,status:"pending"})`, `findUnique`, `zod putCompletionSchema`, 400, retry preserved. 
- `app/api/admin/workers/status/route.ts` — `take` cap + `limit`. 
- `app/api/openapi/route.ts` — `/api/admin/workers/execute` + `limit`. 
- tests: `leader`, `leaderWatch`, `worker-engine`, **new `workersExecuteRoute`**, `workersStatusRoute`. 

## Tools
Netlify CLI `status`/`sites:list`/`functions:list`; Netlify MCP `get-project`, `netlify-coding-rules`; Prisma-Remote (read-only `get_agent_connection`/`list_*`/`get_prisma_postgres_query_insights`; `execute_sql_query` `approval_required` pending/expired; **removed mid-session**); `execute`, `search`. 

## Docs
`tasks-cron-workers.md`, `versions-v3.62.md` v3.62.1, `.agents/CHANGELOG`, `AGENTS`, `Primer`, `agent-memory`, `Lessons`, `HANDOFF`, `TODO`, `.agents/session-todos`, this session, OpenAPI. 

## Verification
`npx tsc --noEmit` clean · ESLint clean on changed · Jest full re-run · quickbuild · `git status`. 
