---
name: product-capability
description: Translate PRD intent, roadmap asks, or product discussions into an implementation-ready capability plan that exposes constraints, invariants, interfaces, and unresolved decisions before multi-service work starts. Use when the user needs an ECC-native PRD-to-SRS lane instead of vague planning prose.
license: MIT
---

# Product Capability

This skill turns product intent into explicit engineering constraints.

Use it when the gap is not "what should we build?" but "what exactly must be true before implementation starts?"

## When to Use

- A PRD, roadmap item, discussion, or founder note exists, but the implementation constraints are still implicit
- A feature crosses multiple services, repos, or teams and needs a capability contract before coding
- Product intent is clear, but architecture, data, lifecycle, or policy implications are still fuzzy
- Senior engineers keep restating the same hidden assumptions during review
- You need a reusable artifact that can survive across harnesses and sessions

## Canonical Artifact

If the repo has a durable product-context file such as `PRODUCT.md`, `docs/product/`, or a program-spec directory, update it there.

If no capability manifest exists yet, create one using the template at:

- `.agents/templates/capability-template.md`

**TradeNext wiring:** This skill is the **PRD-to-SRS lane** before spec/plan. Produce one reusable capability plan saved to `.agents/specs/NN-<feature>-capability.md`, then `spec-driven-development` creates `.agents/specs/NN-<feature>.md`, then `writing-plans` creates `.agents/plans/NN-<feature>.md`. Plan references capability plan + spec. No extra planning stack; no schema/package/env/prod without permission; no auto git; no nested subagents; no `experimental.subagent_depth`.

The goal is not to create another planning stack. The goal is to make hidden capability constraints durable and reusable.

## Non-Negotiable Rules

- Do not invent product truth. Mark unresolved questions explicitly.
- Separate user-visible promises from implementation details.
- Call out what is fixed policy, what is architecture preference, and what is still open.
- If the request conflicts with existing repo constraints, say so clearly instead of smoothing it over.
- Prefer one reusable capability artifact over scattered ad hoc notes.

## Inputs

Read only what is needed:

1. Product intent
   - issue, discussion, PRD, roadmap note, founder message
2. Current architecture
   - relevant repo docs, contracts, schemas, routes, existing workflows
3. Existing capability context
   - `PRODUCT.md`, design docs, RFCs, migration notes, operating-model docs
4. Delivery constraints
   - auth, billing, compliance, rollout, backwards compatibility, performance, review policy

## Core Workflow

### 1. Restate the capability

Compress the ask into one precise statement:

- who the user or operator is
- what new capability exists after this ships
- what outcome changes because of it

If this statement is weak, the implementation will drift.

### 2. Resolve capability constraints

Extract the constraints that must hold before implementation:

- business rules
- scope boundaries
- invariants
- trust boundaries
- data ownership
- lifecycle transitions
- rollout / migration requirements
- failure and recovery expectations

These are the things that often live only in senior-engineer memory.

### 3. Define the implementation-facing contract

Produce an SRS-style capability plan with:

- capability summary
- explicit non-goals
- actors and surfaces
- required states and transitions
- interfaces / inputs / outputs
- data model implications
- security / billing / policy constraints
- observability and operator requirements
- open questions blocking implementation

### 4. Translate into execution

End with the exact handoff:

- ready for direct implementation
- needs architecture review first
- needs product clarification first

If useful, point to the next ECC-native lane:

- `project-flow-ops`
- `workspace-surface-audit`
- `api-connector-builder`
- `dashboard-builder`
- `tdd-workflow`
- `verification-loop`

TradeNext-native lanes:

- `spec-driven-development` (`.agents/rules/spec-driven-development.md`) → `.agents/specs/NN-<feature>.md`
- `writing-plans` (`.agents/skills/writing-plans/SKILL.md`) → `.agents/plans/NN-<feature>.md`
- implement → verify (`npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`; not tested unless run + observed)
- `docs-workflow` / `docs-updater` (`.agents/skills/docs-workflow/SKILL.md`, `.agents/skills/docs-updater/SKILL.md`)
- orchestration: `.agents/orchestration-loop.md`, `.agents/agents/orchestrator.md`, `.opencode/opencode.json`; no nested; no `experimental.subagent_depth`; no auto git

## Output Format

Return the result in this order:

```text
CAPABILITY
- one-paragraph restatement

CONSTRAINTS
- fixed rules, invariants, and boundaries

IMPLEMENTATION CONTRACT
- actors
- surfaces
- states and transitions
- interface/data implications

NON-GOALS
- what this lane explicitly does not own

OPEN QUESTIONS
- blockers or product decisions still required

HANDOFF
- what should happen next and which ECC lane should take it
```

## Good Outcomes

- Product intent is now concrete enough to implement without rediscovering hidden constraints mid-PR.
- Engineering review has a durable artifact instead of relying on memory or Slack context.
- The resulting plan is reusable across Claude Code, Codex, Cursor, OpenCode, and ECC 2.0 planning surfaces.


---

## TradeNext adaptation

- **Canonical location**: `.agents/skills/<name>/SKILL.md`; canonical skills live only in `.agents/skills`; **no `.opencode/skills`**; **no duplicate**.
- **Stronger repo rules win**: `.agents/RULES.md`, `.agents/rules/checklist.md`, `.agents/rules/spec-driven-development.md`, `.agents/security-checklist.md`, `.agents/pre-commit-workflow.md`, `.agents/code-hygiene.md`, `.agents/skills/ecc-conventions/SKILL.md`, `.agents/skills/docs-workflow/SKILL.md`, explicit user approval.
- **TradeNext facts**: Next.js 16 App Router; TypeScript 5.9.3 strict; Prisma 7 + PostgreSQL/TimescaleDB (server-only); Zod 4 at trust boundaries; pino `logger`; NSE server-side proxy `nseFetch`; Jest 30 + Playwright; no `console.log`; no secrets/PII in logs; no schema/package/env/prod changes; **no auto git**; no nested subagents; **preserve validation/security/error handling**; **not tested / not verified** in TradeNext.
- **Repo tooling**: ECC-named MCPs/tools (e.g. firecrawl/exa/fal.ai/dmux/Claude-Code hooks) are optional; TradeNext provides Context7, Playwright, gh_grep, sequential-thinking, memory, chrome-devtools, filesystem, Netlify, OpenRouter; degrade gracefully when a tool is absent.
- **Source**: ECC `affaan-m/ECC` `.agents/skills/<name>` (MIT); adapted for TradeNext by doc-writer. Original validation/security requirements preserved; **not a claim of testing**.
