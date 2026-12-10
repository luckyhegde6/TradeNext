# Decisions — 2026-12-05 — harness stream `harness`

Branch: `feature/prisma-8-upgrade` · HEAD `c7a96fbd` · subagent `harness` · timeout 600s · append-only · not tested.

## D1. Create canonical `.agents/orchestration-loop.md`

**Decision:** Add NEW canonical harness doc `.agents/orchestration-loop.md`; do not duplicate orchestrator content; reference existing `.agents/master-todo.md`, `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/handoffs/SCHEMA.md`, `.agents/commands/orchestrate.md`, `.agents/AGENT-SKILL-MATRIX.md`, `.agents/rules/*`, `.agents/hooks`, `.agents/skills/ecc-conventions`, `.opencode/opencode.json`. `.agents/orchestration-loop.md` was MISSING (verified `dir`). master-todo says "Create/adapt canonical `.agents/orchestration-loop.md` if needed".

- *Context:* task "Implement harness only".
- *Why:* single canonical harness; smallest complete change; no app code.
- *Impact:* `.agents/orchestration-loop.md` NEW.

## D2. Append-only stream `harness`; no shared canonical edits

**Decision:** Append unique `## Stream harness` to `.agents/master-todo.md`; do NOT edit shared `.opencode/opencode.json`, `.agents/AGENT-SKILL-MATRIX.md`, `.agents/agents/*`, `.agents/hooks`, handoffs, `.agents/rules`, `.agents/skills`, root `*.md`, `prisma`, `package.json`, `.env*`.

- *Context:* `.agents/master-todo.md` rules: canonical writes orchestrator-owned; append unique stream only; no shared-file parallel; no clobber; pre-existing uncommitted changes present.
- *Why:* serialize shared; no self-grant; no auto git; no clobber.
- *Impact:* `.agents/master-todo.md` +`## Stream harness` only.

## D3. Tool wiring documented, not self-applied

**Decision:** Require proper `read`,`edit`,`write`,`shell`,`execute`,`skill`,`question` + `glob`,`grep`,`webfetch`,`websearch`,`external_directory` + `memory`,`filesystem`,`sequential-thinking` + ask-user-for-grant; do NOT edit `.opencode/opencode.json`. Record `blocked` + needs grant + exact question owner `orchestrator`→user.

- *Context:* my task lists proper tools + "ask user for grant"; repo says no self-grant; `.opencode/opencode.json` currently V1-style `permission` + capitalized `Read/Write/Edit/Bash/Skill`, no `question`/`execute`, `memory`/`filesystem`/`sequential-thinking` are MCP. OpenCode V2 docs say `permissions` `{action,resource,effect}`, `shell`, `subagent`, `skill`, `question`, `execute`, `external_directory`; V1 fields compatible. Not live-tested.
- *Why:* not fabricate; not claim tested; canonical shared not parallel.
- *Impact:* none (doc only).

## D4. No nested; no `experimental.subagent_depth`; no auto git; no sensitive; no package installs; no `.env*`; no Prisma

**Decision:** Harness forbids nested subagents; no `experimental.subagent_depth`; no auto commit/push/PR/merge/deploy; no schema/package/env/prod; no package installs; no `.env*`; no sensitive; **no Prisma**; no `.opencode/skills`; canonical `.agents/skills`. `.agents/skills` canonical.

- *Context:* task + repo rules + `ecc-conventions`.
- *Impact:* none.

## D5. Closed outcomes + timeout + no-deadlock + not-claim-tested

**Decision:** Closed `provider-blocked|timeout|stalled|error|completed`; timeout before dispatch; liveness 50%/100%; max 1 retry transient; no retry `provider-blocked`; Tier A/B; Tier B fallback; no retry loop; no sleep/poll; `<background-result>`; `blocked`+owner+next; `blocked/needs_context`+exact question+evidence+pending; no tested claim unless run+observed; `## Subagent Status` + `## Handoff Summary` ≤15; changed files+evidence; `Ruling`.

## D6. ECC results

**Decision:** Record observed ECC results read-only; don't claim all 51 imported. `ecc-conventions` exists+loaded; canonical; pending `.opencode` ECC import; explorer session ids + outcomes from `master-todo`/`latest.md`; `.agents/hooks/README.md` ECC conventions; no hook created; not tested.

## D7. Tools used this session

`git status`; `git rev-parse`; `read`; `write`; `edit`; `execute`(search); `tools.memory.search_nodes` (empty); `tools["sequential-thinking"].sequentialthinking`; `skill`; `webfetch`; `shell` read-only listing. No `question` blocking call; precise question returned in output + stream. No Prisma. No git writes. Not tested.

## Transparency

No accidental prod/DB mutations. No user-approved sensitive ops. No package changes. No `.env*`. No app code edited. No shared canonical edited. Not tested.

## 2026-12-06 Prisma-8 Phase 1 + local migration baseline

- Ruling: convert the contract source to native Prisma-8 PSL (`prisma contract print --output prisma/contract.prisma`) and point `prisma.config.ts` at it; keep Prisma-7 `schema.prisma` + packages until runtime parity is proven. Why: the printed contract emits the same storageHash, so no domain drift. Cost if wrong: revert the two config/file changes.
- Ruling: establish the Prisma-8 migration graph on LOCAL Docker only: `db verify --schema-only` → `db sign` → `migration plan` → `migration check` → `db migrate --show` → `db verify` full. No reset/drop; no production; explicit local URL only (no `.env*` read).
- Ruling: do not run `prisma skills sync` yet; it would overwrite the TradeNext-adapted `prisma-8` skill. CLI warning is non-blocking.
- Not tested: no tsc/Jest/lint/quickbuild/Playwright run in this step.
