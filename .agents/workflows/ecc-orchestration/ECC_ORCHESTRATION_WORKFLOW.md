# ECC Agent Orchestration Workflow — read → decompose → dispatch → monitor → verify → hand off

> Companion to `.agents/orchestration-loop.md`, `.agents/master-todo.md`,
> `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`,
> `.agents/commands/orchestrate.md` and `.agents/docs/orchestration-visual.md`.
> ECC skills are canonical under `.agents/skills/<name>/SKILL.md`; **no `.opencode/skills`**.
> **No nested subagents; no `experimental.subagent_depth`; no auto git. Not tested by this doc pass.**

## 0. Start of dispatch

1. Read `@HANDOFF.md` → `.agents/handoffs/active/latest.md` → `@Primer.md` → `@Lessons.md` → `.agents/session-todos.md`, plus `.agents/master-todo.md` and the agent/skill matrix.
2. Set a **timeout budget before dispatch**; register one Master Todo dispatch row: unique stream id, agent, narrow objective, file scope, timeout.
3. Load `ecc-conventions` + the owning skills; ask for a grant before any sensitive action — no self-grant.

## 1. Decompose

- Split into ≥2 independent workstreams with **disjoint files** and no shared decision. One narrow objective per subagent.
- Tier A = parallel subagents when the provider permits; every dispatch must also have a Tier B = chunked sequential inline fallback. Never block Tier A on Tier B.
- Serialize shared files (`.opencode/opencode.json`, `.agents/AGENT-SKILL-MATRIX.md`, `.agents/agents/*`, hooks, handoffs, `.agents/master-todo.md`). **No shared-file parallel.**

## 2. Dispatch

- Subagent keeps its own session todo and appends **only** a unique `## Stream <id>` section to `.agents/master-todo.md`; it never rewrites another stream. Orchestrator merges.
- Required tools: `read`, `glob`, `grep`, `edit`, `write`, `shell`, `execute`, `skill`, `question`, plus `memory` / `filesystem` / `sequential-thinking` where useful. Missing tool → ask for a grant; do not self-grant.
- No nested `subagent`; no `experimental.subagent_depth`; no `.opencode/skills`; no auto commit/push/PR/merge/deploy; no schema/package/env/prod; no `.env*`; no process kill beyond servers you started.

## 3. Monitor

- Closed outcomes only: `provider-blocked | timeout | stalled | error | completed`.
- Max **one** bounded retry for a transient error; **never** retry `provider-blocked`. No sleep/poll — use `<background-result>` notifications.
- On timeout/stalled/error: inspect output + pending todos + file diffs, respawn only pending work, then fall back to Tier B inline. Never loop indefinitely.
- Ambiguity → `blocked/needs_context` + exact question + evidence + pending todos; orchestrator asks the user via `question` and follows up on the same `sessionID`.

## 4. Verify and hand off

1. `completed` output alone is **not** completion: verify the output, the file diffs and the applicable commands (`npx tsc --noEmit`, `npm run test` alone, `npm run lint`, `npm run quickbuild`, Playwright) before striking off the dispatch row.
2. No tested claim unless the command actually ran; record commands + observed output in the stream section.
3. Hand off through files, not conversation memory: session `decisions.md` + `flow.md`, `.agents/handoffs/active/latest.md`, `.agents/session-todos.md`, master-todo stream.
4. Apply `docs-updater` after any real implementation; if the task was docs-only, say so explicitly.

## 5. Gates and fallback

| Situation | Action |
|-----------|--------|
| Missing specialist | general agent, same safety gates, no broader authority |
| `provider-blocked` | no retry → Tier B inline |
| Sensitive action | `question` to user → grant → serialized edit; never self-grant |
| `.opencode/opencode.json` edit | re-`JSON.parse`, no raw control chars, re-read/reload, verify `.env*` deny + no `experimental.subagent_depth` |
| Git write, merge, deploy | user-only; agent never auto |
| Secret or PII | stop, redact, never copy into docs/memory/logs |

## Sources

`.agents/orchestration-loop.md` · `.agents/master-todo.md` · `.agents/agents/orchestrator.md` · `.agents/agents/orchestrator-health.md` · `.agents/commands/orchestrate.md` · `.agents/handoffs/flow/agent-to-agent.md` · `.agents/docs/orchestration-visual.md` · `.agents/AGENT-SKILL-MATRIX.md`
