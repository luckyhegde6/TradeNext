# Flow — 2026-12-05 — harness stream `harness`

## 1. Symptom / ask

Subagent `harness`, timeout 600s, "Implement harness only." Read required sources; create/adapt canonical `.agents/orchestration-loop.md`; enforce rules; append unique stream `harness`; report changed files + evidence; not claim tested; no Prisma. No app-code edit.

## 2. Root-cause trace

`.agents/orchestration-loop.md` MISSING (`dir` → not found). Canonical loop currently split across `.agents/master-todo.md` §"Subagent task lifecycle / orchestration loop / no-deadlock", `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/commands/orchestrate.md`, `.agents/handoffs/SCHEMA.md`, `.agents/handoffs/flow/agent-to-agent.md`. Shared `.opencode/opencode.json` uses V1-style `permission` + capitalized `Read/Write/Edit/Bash/Skill`, lacks `question`/`execute`, `memory`/`filesystem`/`sequential-thinking` are MCP not agent tools. Not verified live; not tested.

## 3. Code changed this session

| File | Change | Why |
|------|--------|-----|
| `.agents/orchestration-loop.md` | NEW canonical harness | implement harness only |
| `.agents/master-todo.md` | append `## Stream harness` only | append-only unique stream; orchestrator merges |
| `.agents/sessions/2026-12-05-c7a96fbd/decisions.md` | NEW | mandatory per-session decisions |
| `.agents/sessions/2026-12-05-c7a96fbd/flow.md` | NEW | mandatory per-session flow |

No app code. No shared canonical edits. No `.opencode/opencode.json` edit. No `.agents/skills` edit. No `.opencode/skills`. No Prisma. No package installs. No `.env*`. No sensitive. No auto git.

## 4. Verified so far (evidence; not tested)

- `git status --short` before edits: branch `feature/prisma-8-upgrade`; pre-existing modified `.agents/*` + `.opencode/opencode.json` + untracked `.agents/master-todo.md`, `.agents/skills/ecc-conventions/`; no clobber.
- `git rev-parse --short=8 HEAD` → `c7a96fbd`.
- `dir .agents\orchestration-loop.md` → not found before create.
- Reads observed: master-todo, orchestrator, orchestrator-health, opencode.json, AGENT-SKILL-MATRIX, SCHEMA, rules, hooks README, orchestrate, agent-to-agent, `.opencode/package.json`, `.opencode` listing, ecc-conventions, `.agents/INDEX.md`, session rules, `.agents/opencode` skill. ECC results recorded.
- `tools.memory.search_nodes` → empty; `sequential-thinking` ran; `webfetch` OpenCode permissions OK.
- Not run: `npx tsc`, `npm run test`, `npm run lint`, `npm run quickbuild`, Playwright, `git diff --check`, JSON validation of edited shared file (none edited). **not tested**.

## 5. Verification matrix (definition of done)

| Check | Command/action | Pass criterion | Status |
|-------|----------------|----------------|--------|
| Harness doc exists | `read .agents/orchestration-loop.md` | canonical content | done (read back not re-run; not tested) |
| Append-only stream | `read .agents/master-todo.md` tail | `## Stream harness` appended; others intact | done (not tested) |
| No shared parallel | `git status` + `git diff` | only my 4 files + pre-existing untouched | recommend orchestrator run; not tested |
| No `experimental.subagent_depth` | `grep` | no new occurrence | none added; not tested |
| No `.opencode/skills` | `dir` | not created | not created; not tested |
| No Prisma / no package / no `.env*` / no sensitive / no auto git | inspect | none | none; not tested |

## 6. Execution order (replay)

1. `git status` + `git rev-parse`.
2. Read required sources + rules + hooks + `.opencode` + `.agents/INDEX.md`.
3. `git status` check pre-existing changes; no clobber.
4. `execute` `search`; `memory.search_nodes`; `sequential-thinking`; `skill`; `webfetch`.
5. Verify `.agents/orchestration-loop.md` missing.
6. `write` `.agents/orchestration-loop.md`.
7. `edit` append `## Stream harness` to `.agents/master-todo.md`.
8. `write` session `decisions.md` + `flow.md`.
9. No git writes; no tests run; report changed files + evidence; not claim tested; no Prisma.

## Notes

- **not tested**; no auto git; no package installs; no schema/package/env/prod; no `.env*`; no sensitive; no Prisma; no nested; no `experimental.subagent_depth`; no shared-file parallel; append-only `## Stream harness`; canonical writes orchestrator-owned; not claim tested.
- `question` tool not blocking-invoked; precise grant question returned in output + stream; no self-grant.

## 2026-12-06 Flow

1. `npx prisma contract print --output prisma/contract.prisma --format human` → written; PN_INDEX_REDUNDANT ×6.
2. Edited `prisma.config.ts`: removed `prisma7Schema` import; `contract: 'prisma/contract.prisma'`.
3. `npx prisma contract emit` → storageHash 9377d9db…6d16 (unchanged), profileHash 3916f444…a8b2.
4. `npx prisma db verify --db postgresql://postgres:postgres@localhost:5432/tradenext` → CONTRACT.MARKER_MISSING (exit 4).
5. `npx prisma db verify --schema-only --db …` → schema satisfies contract.
6. `npx prisma db sign --db …` → signed 9377d9db…; ref db advanced.
7. `npx prisma migration plan --name prisma8-baseline` → prisma/migrations/app/20261205T1927_baseline.
8. `npx prisma migration check` → all checks passed.
9. `npx prisma db migrate --show --db …` → already up to date, nothing to run.
10. `npx prisma db verify --db …` → marker and schema match contract.
