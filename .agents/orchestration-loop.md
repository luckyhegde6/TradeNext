# Orchestration Loop (Canonical Harness)

> **Canonical harness** for TradeNext orchestration. Single source of truth for the
> dispatch → monitor → recover → hand-off loop, no-deadlock rules, tool wiring,
> permissions, and stream conventions. **Harness only — no app-code edits.**
>
> Builds on (does not duplicate): `.agents/master-todo.md`,
> `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`,
> `.agents/handoffs/SCHEMA.md` (v1.1), `.agents/handoffs/flow/agent-to-agent.md`,
> `.agents/commands/orchestrate.md`, `.agents/AGENT-SKILL-MATRIX.md`,
> `.agents/rules/session-memory-rules.md`, `.agents/rules/session-decisions-flow.md`,
> `.agents/rules/checklist.md`, `.agents/hooks/README.md`, `.agents/RULES.md`,
> and canonical skills `ecc-conventions` (`.agents/skills/ecc-conventions/SKILL.md`) + `unified-memory` (`.agents/skills/unified-memory/SKILL.md`) + `mcp-server-patterns` (`.agents/skills/mcp-server-patterns/SKILL.md`, when building/debugging an MCP server — no package installs; no `.opencode/skills`) + `frontend-patterns` (`.agents/skills/frontend-patterns/SKILL.md`, for frontend/UI streams — React/Next.js components, state, data fetching, performance, forms, accessibility).
> On conflict, **stronger repo rules + explicit user approval win**.

## Scope & non-goals

- **Harness only.** Implement the orchestration loop + tool/permission wiring + stream conventions. No app feature work, no test changes, no schema changes.
- **Canonical skills live in `.agents/skills/<name>/SKILL.md`.** Never create `.opencode/skills`. No duplicate skills.
- **No nested subagents.** A dispatched child never spawns another subagent; a task from another agent counts as a user request with no extra authority. No `experimental.subagent_depth` (never add/modify; no nested).
- **No auto git.** No auto-commit, push, PR, merge, deploy. Git ops only on explicit user request; `git status`/`git diff` read-only are safe. No `gh` unasked.
- **No sensitive ops without explicit grant.** No schema/package/env/prod changes; **no package installs**; **no `.env*`** reads/writes/touch; no secrets/PII in logs/output; no `rm -rf`; no production targeting; no DB modifications/migrations/data changes; no auth/admin changes. **No Prisma** in the harness: no `prisma generate`, `prisma contract emit`, `prisma db update`/`migration plan`/`db migrate`/`db verify`, `migrate reset`, `db drop`, no Prisma-Remote writes; don't invent `.prisma/client/default`. App repo Prisma rules still apply elsewhere; this harness adds nothing.
- **No silent failures.** Record blockers; `blocked` + owner + next; closed outcomes only; no retry loop; safe fallback; honest reporting. **No tested claim** unless commands were run and outputs observed; otherwise say `not tested` / `not verified` / `unknown` / `blocked`.
- **Serialize shared.** Canonical writes are orchestrator-owned. Shared files (`.opencode/opencode.json`, `.agents/AGENT-SKILL-MATRIX.md`, `.agents/agents/*`, `.agents/hooks`, handoffs, `.agents/master-todo.md`, `.agents/rules`, `.agents/skills`, root `*.md`, `prisma`, `package.json`, `.env*`) are never edited in parallel. **No shared-file parallel.** Subagents append-only a unique stream; orchestrator merges/reconciles; conflicts reconcile; re-read + `git status` + `git diff` before trusting.

## Required reads (before work)

`git status` first (know what changed; no clobber). Then `.agents/master-todo.md`, `.agents/handoffs/active/latest.md`, `.agents/session-todos.md`, `.agents/agents/*`, `.agents/AGENT-SKILL-MATRIX.md`, `.agents/handoffs/SCHEMA.md`, `.agents/rules`, `.agents/hooks`, `.opencode`, relevant `.agents/skills`, `memory`. Short memory-graph query before large docs. Read indexes first; targeted slices; no transcript dumps. Load `ecc-conventions`. Load `unified-memory` to reconcile durable context across harnesses with `.agents`, `memory`, `.agents/session-todos`, `.agents/handoffs`, `.agents/sessions`, `agent-memory.md`, `Lessons.md`, `.agents/master-todo`; **no ECC Memory Vault unless existing**; no secrets; no auto git; no nested; no `experimental.subagent_depth`. Record **ECC results** observed; don't claim all ECC imported; `.agents/skills` canonical.

## The loop (no-deadlock)

1. **On dispatch:** record timeout budget BEFORE dispatch + unique stream id + agent + task + scope + timeout + outcome; orchestrator appends Master Todo entry; child keeps own session todo; shares `.agents/master-todo.md`, `.agents/handoffs`, `.agents/session-todos`, `.agents/sessions`, `.agents`, `.opencode`, relevant `.agents/skills`, `.agents/agents`, `.agents/rules`, `memory`. One dispatch = one narrow objective + explicit file scope. Never assign same file to parallel streams. Use `sequential-thinking`, `filesystem`, `memory`, required MCPs.
2. **Capability probe once per session/turn:** one trivial read-only dispatch. Success → **Tier A**. Deterministic provider block → `provider-blocked`, switch whole turn **Tier B**, say once. **No retry.** **Never block on Tier A**; every stream needs a **Tier B** chunked-sequential-inline path. **No sleep/poll**; use `<background-result>`. Turn budget ≤ ~50% on dispatches; don't start new streams when exhausted.
3. **Decompose:** ≥2 independent workstreams → decompose; mark `independent` or `depends-on: <stream>`. Independent = no shared file, no ordering dependency, no shared decision/output contract; shared file/ordering ⇒ sequential. Declare **Tier used** (A/B) in response + handoff. **No shared-file parallel.**
4. **Timeout / liveness:** never dispatch without budget; progress before budget; ≤50% no output = at-risk; 100% no completion = `stalled` → abort. Never wait indefinitely.
5. **Closed outcomes** (nothing else; map unknowns to closest + raw error): `provider-blocked | timeout | stalled | error | completed`. **Max 1 retry** per stream for transient `error|timeout|stalled`; **never retry `provider-blocked`.** Second failure → downgrade **that stream** to Tier B; other streams keep running. On timeout/stalled/error inspect output + pending todos + file diffs; respin pending with bounded timeout; Tier B fallback. Verify before trusting; strike-off/check done only after output verified + file diffs + required verification.
6. **Clarification:** child cannot resolve ambiguity → `blocked/needs_context` + exact question + evidence + pending todos; orchestrator asks user via `question`; on user input orchestrator updates Master Todo + child session todo + sends follow-up to same `sessionID`; no silent assumptions; no auto prod/schema/package/env.
7. **Permissions / grant:** child has proper tools (below); child may ask orchestrator; orchestrator may ask user for grant; **no self-grant**; on grant orchestrator updates permissions + todo + respawns/follows up; **not nested `subagent`**; **no `experimental.subagent_depth`.**
8. **Observations / learnings:** record facts, outputs, commands, `Ruling`, conflicts, blockers, changed files, verification; no secrets; `memory` + `filesystem`; append observations `.agents` + `memory`. Near session end / `compaction`: harvest learnings → `.agents/Lessons.md`, `.agents/agent-memory.md`, `.agents/master-todo.md`, `.agents/session-todos.md`, `.agents/handoffs/active/latest.md`, `.agents/handoffs/flow/agent-to-agent.md`, `.agents/sessions/<date-hash>/decisions.md+flow.md`, `.agents/skills`, `.agents/agents`, `.agents/rules`, `memory`. Improve harness + loop + self-healing + orchestration; `self-heal` + `orchestrator-health`; verify no hallucination; **not auto edit app code**; **no auto git.**
9. **Self-healing:** `systematic-debugging`; `verification-before-completion`; no silent failure; safe fallback; smallest reproducible check; fix cause not symptom; no test weakening; no claim until run; re-verify before trusting; `orchestrator-health`. Harness self-heal is separate from app `self-heal`. App verification as applicable: `npx tsc --noEmit`, `npm run test` **alone** (never chained with `;`), `npm run lint`, `npm run quickbuild`, `check-tsc-baseline`, `check-doc-sizes`, Playwright, `git diff`, `git status`. **No tested claim** without observed output. Preserve pending + failed + evidence.

## Scenario routing

Route each request to the smallest agent set that can finish it. Left of `/` = requested ECC role; right = TradeNext agent wired in this repo when the role is not available.

| Scenario | Agent(s) |
|----------|----------|
| Feature development | `feature-developer` / `orchestrator` + `plan` + `tdd` + `code-writer` + `qa` + `doc-writer` |
| Deep research | `deep-researcher` / `explore` |
| UI builder | `ui-builder` / `ux-designer` |
| E2E tester | `e2e-tester` / `e2e-agent` |
| E2E feature dev | `e2e-feature-developer` / `e2e-agent` + `code-writer` |
| DB migration | `db-migration` / `devops` |
| Bug analysis | `bug-hunter` |

## Fallback

When a specialized agent is unavailable, use the general-purpose agent (`general`) with broader permission BUT the same safety gates: **no auto git, no merge/deploy, no production, no `.env*`, no package/schema/env/prod without explicit approval.** Fallback never widens authority; if the general agent cannot respect a gate, mark `blocked` + owner + next.

## Provider-blocked

Report `provider-blocked` **once**, do **not** retry in a loop, and continue the whole turn **Tier B inline** (chunked sequential). No sleep/poll. Other streams keep their recorded outcomes.

## Merge / deploy is user-only

**PR merge is NEVER done by any agent.** Merge, deploy, production changes, and release are user-only actions. Agents may prepare a branch or PR body only when explicitly asked; `gh pr merge` stays denied.

## PII / secrets

All agents follow `.agents/rules/secrets-and-pii.md` (+ `.agents/security-checklist.md`): never read/print/write `.env*`; never echo tokens/passwords/connection strings; redact in logs/docs/memory/commits; no PII in examples; no secrets in prompts or subagent reports. A secret that appears is stopped and redacted, never copied.

## Tool wiring (proper)

Child tools (exactly; no nested `subagent` for children):

- **Core:** `read`, `edit`, `write`, `shell`, `execute`, `skill`, `question`, `glob`, `grep`, `webfetch`, `websearch`, `external_directory`. (`read/edit/write/shell/execute/skill/question` required.) `shell` = `shell` not `bash`; `execute` = Code Mode. `edit` covers `edit`+`write`+`patch`. `subagent` is orchestrator-only; **not** for nested children.
- **Memory/context MCP:** `memory`, `filesystem`, `sequential-thinking` (required); `unified-memory` (`.agents/skills/unified-memory/SKILL.md`) reconciles with `.agents`, `memory`, `.agents/session-todos`, `.agents/handoffs`, `.agents/sessions`, `agent-memory.md`, `Lessons.md`, `.agents/master-todo`; no ECC Memory Vault unless existing; no secrets. Other MCPs when available + relevant (`context7`, `gh_grep`, `opencode`, `playwright`, `chrome-devtools`, `netlify`, `Prisma-Remote`, …). Short memory query before large docs; redirect large output `.context/out/` + slice. **No Prisma** in harness; `Prisma-Remote` not granted; no schema/package/env/prod.
- **Permissions:** default `ask`; explicit `allow`/`deny`; last match wins. Allow read-only discovery (`read`,`glob`,`grep`, `git status`/`git diff`/`git log`, safe tests). `read` deny `.env*`; no `.env*` reads/writes/touch. `edit` **ask** `prisma/**`, `.env*`, `package.json`, shared canonical; `.env*` **deny**. `shell` **ask** by default; deny `rm -rf *`, no auto-git, no `git push`/merge/deploy, no `npm install`, no `npx prisma *` writes, no `migrate reset`/`db drop`. `skill` allow canonical `.agents/skills`. `question` allow. `external_directory` **ask**. `doom_loop` **ask**. No `experimental.subagent_depth`.
- **Ask user for grant:** sensitive ops require explicit grant (`question` / orchestrator → user). Child can't self-grant. On grant orchestrator updates permissions + todo + respawns/follows up. No sensitive; no `.env*`; no secrets; no package installs; no schema/package/env/prod; no auto git; no nested.
- **Git / gh:** no auto `gh` push/merge/PR; no `gh` unasked; `gh-helper` only requested/no merge; `gh * merge *` deny; no `git push`, `git commit`, `git merge`; no `gh` merge. No auto commit/push/PR/merge/deploy.
- **Canonical reference:** `.opencode/opencode.json`. Do not fabricate tool names; verify against `opencode` skill + `https://opencode.ai/docs/permissions` + `https://opencode.ai/docs/agents` + `https://opencode.ai/config.json`. `.agents/skills` canonical; no `.opencode/skills`. Shared canonical edits are serialized; no shared-file parallel. Requested agents wired: `code-writer`, `ux-designer`, `devops`, `code-reviewer`, `e2e-agent`, `qa`, `gh-helper`. `.agents/agents/code-writer.md` created for `code-writer`; existing `gh-helper` not duplicated. Proper child tools `read`/`edit`/`write`/`shell`/`execute`/`skill`/`question` + `memory`/`filesystem`/`sequential-thinking` + required MCPs; no nested `subagent`; no `experimental.subagent_depth`.

## Shared-file serialization + append-only stream

- Shared files serialized; **no shared-file parallel.** Append-only unique **`## Stream <id>`**; never rewrite others; orchestrator merges. **This stream id is `harness`.**
- Subagent append to `.agents/master-todo.md` only `## Stream <id>`; canonical writes orchestrator-owned. Unique stream **`harness`** here. Not claim tested. No shared-file parallel. No auto git. No package installs. No schema/package/env/prod. No `.env*`. No sensitive. No nested. No `experimental.subagent_depth`. No Prisma.
- Per-session `.agents/sessions/<YYYY-MM-DD>-<first-8-commit-hash>/{decisions.md,flow.md}` (MANDATORY; subagent append own session; no secrets).

## Output shape (bounded; no transcripts; no secrets)

- `## Subagent Status` one row per dispatch: `| Dispatch | Agent | Tier | Budget | Outcome | Notes |`; closed outcomes; `none … no dispatch` when nothing dispatched. `.agents/handoffs/SCHEMA.md` §8.
- `## Handoff Summary` ≤15 lines: **Tier used** · **State** · **Verified** (commands+outputs or `not tested`/`not checked`/`unknown`) · **Blocked** (+owner+next) · **Next**. §9.
- **Report changed files + why + evidence (commands+outputs)**; blockers + next; `Ruling`; **not claim tested** unless run + observed. Tier used + streams + outcomes + blockers + next + resume-from (`@HANDOFF.md`, `.agents/handoffs/active/latest.md`, `.agents/session-todos.md`, `.agents/sessions/...`, `.agents/master-todo.md`, `memory`). Stop when done, needs user decision, or blocked; say which. No silent failure.

## Stream `harness`

Unique stream id `harness`. Append-only. Not tested. No app-code edit. No shared-file parallel. Canonical writes orchestrator-owned. No auto git. No package installs. No schema/package/env/prod. No `.env*`. No sensitive. No nested. No `experimental.subagent_depth`. No Prisma. Not claim tested.

## See also

`.agents/master-todo.md` · `.agents/agents/orchestrator.md` · `.agents/agents/orchestrator-health.md` · `.agents/commands/orchestrate.md` · `.agents/handoffs/SCHEMA.md` · `.agents/handoffs/flow/agent-to-agent.md` · `.agents/AGENT-SKILL-MATRIX.md` · `.agents/rules/session-memory-rules.md` · `.agents/rules/session-decisions-flow.md` · `.agents/rules/checklist.md` · `.agents/rules/durable-memory.md` · `.agents/rules/tool-output-protocol.md` · `.agents/hooks/README.md` · `.agents/skills/ecc-conventions/SKILL.md` · `.opencode/opencode.json` · `.agents/specs/v3.40.0-agentic-context-orchestration.md` (W7 harness) · `.agents/plans/v3.40.0-agentic-context-orchestration.md`.

## Stream code-writer

Unique stream id `code-writer`. Append-only. Created `.agents/agents/code-writer.md` for `code-writer`; registered `code-writer` in `.opencode/opencode.json`; added `.agents/AGENT-SKILL-MATRIX.md` row. Load `ecc-conventions`; canonical `.agents/skills`; no `.opencode/skills`. No nested `subagent`; no `experimental.subagent_depth`. Proper `read`,`edit`,`write`,`shell`,`execute`,`skill`,`question`; `memory`,`filesystem`,`sequential-thinking`; required MCPs when available. Permissions `ask`; read-only discovery allowed; `.env*` denied; no secrets; no auto git; no package installs; no schema/package/env/prod; no production; no `rm -rf`; no auto `gh` push/merge/PR; `gh-helper` only requested/no merge. Serialize shared; no shared-file parallel. Smallest complete change; preserve validation/security/error handling. Not claim tested unless run + observed.

## Stream qa-code-writer

Unique stream id `qa-code-writer`. Append-only. QA subagent (spawned by another session; no nested `subagent`; timeout budget 600s; no Tier A/B dispatch from this child).

**Verified (read-only evidence, `read` + `grep` observed outputs).**
- `.agents/agents/code-writer.md` — exists; role/tools/permissions; no nested `subagent`; `subagent` not granted; no auto git; no `.env*`; no package installs; no schema/package/env/prod; no production; no `experimental.subagent_depth`; loads `ecc-conventions`; canonical `.agents/skills`; append-only unique `## Stream <id>` only where allowed; output `not tested` unless run + observed.
- `.opencode/opencode.json` `agent.code-writer` — present (line 210); `"mode": "subagent"`; `permission` default `"*": "ask"`; `read` allow + `.env*`/`*.env*`/`**/.env*` deny; `edit` ask + `.env*` deny + `prisma/**`/`package.json` ask; `write` ask; `shell` ask + read-only `git status`/`git diff`/`git log` + `grep`/`rg` allow + `npm run test`/`npm run lint` allow + `git push`/`git commit`/`git merge` deny + `npm install` deny + `npx prisma *` ask + `npx prisma migrate reset`/`npx prisma db drop` deny + `rm -rf` deny; `execute` ask; `skill` allow canonical; `question` allow; `task` deny; `subagent` deny; `external_directory` ask. No `experimental` key; no `experimental.subagent_depth`. Global `permission` mirrors no-`.env*`, no auto-git, no package install, no prod/Prisma-destructive.
- `.agents/AGENT-SKILL-MATRIX.md` `code-writer` row (line 21) — `code-writer` present; primary `ecc-conventions`; proper `read`/`edit`/`write`/`shell`/`execute`/`skill`/`question`; `memory`/`filesystem`/`sequential-thinking`; required MCPs; `ask`; no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent`; no `experimental.subagent_depth`; no auto `gh` push/merge/PR. Matrix policy: canonical `.agents/skills/<name>/SKILL.md`; no `.opencode/skills`; no duplicate; wire `.opencode/opencode.json` `agent:`; no `experimental.subagent_depth`.
- `.agents/orchestration-loop.md` — canonical harness; harness-only; no nested subagents; no `experimental.subagent_depth`; no auto git; no sensitive ops; no `.env*`; no package/schema/env/prod; no Prisma; no `rm -rf`; no `gh` unasked; shared files serialized; append-only unique `## Stream <id>`; subagent append `.agents/master-todo.md` only `## Stream <id>`; orchestrator merges; `## Stream harness`; `## Stream code-writer` precedent; closed outcomes; no tested claim unless run + observed.
- Grep `experimental|subagent_depth` — no key named `experimental`/`experimental.subagent_depth`; matches are prose prohibitions (`no experimental.subagent_depth` / `no modify`). 
- Skills loaded via `skill`: `ecc-conventions`, `playwright-e2e`, `playwright-debug` (QA required).

**Constraints honored.** No schema/package/env/prod changes; no `.env*` reads/writes/touch; no auto git; no `gh`; no package installs; no `experimental.subagent_depth`; no nested subagents; no secrets/PII output; no app-code edits; no Prisma; no testing claim. 

**Changed file.** `.agents/orchestration-loop.md` — appended this unique `## Stream qa-code-writer` section only; append-only; no shared-file rewrite; no other files changed by this stream. Canonical writes remain orchestrator-owned; re-read + reconcile before trusting.

**Ruling.** `code-writer` agent profile + `.opencode/opencode.json` `code-writer` wiring + `.agents/AGENT-SKILL-MATRIX.md` `code-writer` row + `.agents/orchestration-loop.md` are consistent per requested verification scope; no `experimental.subagent_depth`; no nested; no auto git; no `.env*`. 

**Not tested.** No commands run against app code; no `npm run test`, `npm run test:e2e`, `npx tsc`, `npm run lint`, `npm run quickbuild`, or Playwright executed in this stream; nothing claimed tested. **Verified** = file reads + grep evidence + append observed, not runtime/test verification. **Blocked/unknown:** none in scope; orchestrator must merge/serialize shared file and run required verification separately. **Next:** orchestrator re-reads `.agents/orchestration-loop.md`, reconciles stream, proceeds; no nested.

## Skill trim plan (agent-sort DAILY/LIBRARY)

- **Canonical:** `.agents/AGENT-SKILL-MATRIX.md` → `## DAILY vs LIBRARY trim plan (agent-sort, evidence-backed)`. Built by `agent-sort` (`.agents/skills/agent-sort/SKILL.md`) from repo evidence; **not tested**. Two buckets only.
- **DAILY:** `ecc-conventions`, `docs-workflow`, `docs-updater`, `shell`, `superpowers`, `ponytail`, `bug-finder`, `api-design`, `backend-patterns`, `frontend-patterns`, `nse-integration`, `prisma-client-api`, `playwright-e2e`, `playwright-debug`, `netlify-deploy-debug`, `security-review`, `.agents/rules`, `.agents/orchestration-loop.md`, `.githooks`, `/orchestrate`, `/docs-update`, `/pre-commit-check`. Dispatch children with relevant DAILY skills + `ecc-conventions` + explicit file scope + timeout budget.
- **LIBRARY:** retained not always-loaded; canonical `.agents/skills/*` not in DAILY + occasional commands/agents; reachable via `skill`, matrix, commands; `LIBRARY` ≠ delete; no re-import. Off-stack not promoted (no `.py`, no `@supabase/*`, no `expo`/`react-native`, no Cloudflare-Workers deploy; Netlify).
- **Constraints:** no batch imports; no `.opencode/skills`; no duplicates; no nested subagents; no `experimental.subagent_depth`; no package/schema/env/prod; no `.env*`; no sensitive; no Prisma schema/package changes; no Prisma-destructive; no auto git; no prod; no auto `gh`. `.agents/skills` canonical; `.opencode/opencode.json` canonical reference; shared files serialized; no shared-file parallel. Verification honest; not tested unless run + observed.

## Stream skills-api-backend

Unique stream id `skills-api-backend`. Append-only. Wired canonical `api-design` (`.agents/skills/api-design/SKILL.md`) + `backend-patterns` (`.agents/skills/backend-patterns/SKILL.md`) into `.agents/AGENT-SKILL-MATRIX.md`, proper agents `code-writer`, `integrator`, `code-reviewer` in `.opencode/opencode.json` + `.agents/agents/*.md`, `docs-workflow` (`.agents/skills/docs-workflow/SKILL.md`), and this orchestration loop. Canonical `.agents/skills`; no `.opencode/skills`; no duplicate; no nested `subagent`; no `experimental.subagent_depth`; no auto git; no package/schema/env/prod; no `.env*`; no Prisma; no production. Not tested.

## Stream frontend-patterns

Unique stream id `frontend-patterns`. Append-only. Wired canonical `frontend-patterns` (`.agents/skills/frontend-patterns/SKILL.md`, `name: frontend-patterns`, React/Next.js component composition, state management, data fetching, performance, forms, accessibility) into `.agents/AGENT-SKILL-MATRIX.md` (agent rows `code-writer`, `ux-designer`, `e2e-agent` + skill inventory), `.agents/agents/ux-designer.md`, `.agents/agents/e2e-agent.md`, `.agents/agents/code-writer.md`, `.opencode/opencode.json` (`agent` prompts `code-writer`, `ux-designer`, `e2e-agent`: load `frontend-patterns`), `docs-workflow` (`.agents/skills/docs-workflow/SKILL.md` skill map), and this orchestration loop. Canonical `.agents/skills`; no `.opencode/skills`; no duplicate skill; no nested `subagent`; no `experimental.subagent_depth`; no auto git; no package installs; no package/schema/env/prod; no `.env*`; no Prisma; no production. No app-code edits. Not tested.
