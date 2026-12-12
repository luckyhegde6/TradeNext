---
name: spec-driven-development
description: Use when implementing any feature or behavior change, adding routes/screens/jobs, changing schemas, or preparing a capability plan, spec, and ordered verifiable plan before code.
license: MIT
---

# Spec-Driven Development — TradeNext

**Canonical workflow:** read `.agents/rules/spec-driven-development.md` in full. **Canonical skills:** `.agents/skills/`; no `.opencode/skills`; no duplicate. This skill supplies discovery + required order; repo rule wins.

## Required order

1. **Product intent + repo constraints.** Never invent product truth; mark unknowns `OPEN QUESTIONS`; flag conflicts. No nested subagents; no auto git; no package/schema/env/prod without explicit permission. Preserve validation/security/error handling.
2. **Capability plan.** Load `product-capability`. Copy `.agents/templates/capability-template.md` → `.agents/specs/NN-<feature-name>-capability.md`. Include `CAPABILITY`, `CONSTRAINTS`, `IMPLEMENTATION CONTRACT`, `NON-GOALS`, `OPEN QUESTIONS`, `HANDOFF`. **Stop for human clarification + approval** if `OPEN QUESTIONS` isn’t empty or `HANDOFF` isn’t `ready for direct implementation`.
3. **Spec.** Only after capability approval, copy `.agents/templates/spec-template.md` → `.agents/specs/NN-<feature-name>.md`, reference capability plan, fill every section or mark `N/A` with reason. Explicit test cases, routes + Zod shapes + auth + responses, exact data/schema implications, verification + Definition of Done. **Human approval required.**
4. **Plan.** Only after capability + spec approval, invoke `writing-plans`. Copy `.agents/templates/plan-template.md` → `.agents/plans/NN-<feature-name>.md`. Reference capability + spec. Ordered atomic steps; exact files/functions/tests; per-step check commands + expected output; test strategy; risks; doc checklist; verification commands. **Human approval required.**
5. **Implement only after plan approval.** Follow ordered steps; verify each; re-review edits; keep scope. No silently changed product truth or requirements; re-review changed capability/spec/plan.
6. **Verify + document.** Run all plan verification + Definition of Done. `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`; Playwright for UI; other verification required by spec. **Report actual runs + results; say not tested if not run.** `docs-workflow` + `docs-updater`; required doc updates. No commit/push/PR/merge/deploy unless explicitly requested; then separate approvals still apply.

## Scope checks

- **Trivial** typo, import reorder, comment-only change, dependency bump, config-only change may skip spec **only with documentation**; not disguised behavior changes.
- **Feature** work starts with spec. Split multiple independent projects; one plan per subsystem.
- **No code** before approval except read-only investigation. Capability DRAFTs don’t imply spec/plan approval.
- **No hidden product choices:** which params, safe bounds, evaluation, schema, notification types, rollout, rollback, sensitive ops must be explicitly resolved, not guessed.

## Output shapes

**Capability DRAFT** must list proposed vs verified facts + exact `OPEN QUESTIONS`. **Spec** states what WILL happen, not ambiguous `should` / `might`. **Plan** uses copy-pasteable checks. **Handoff** records status, blockers, evidence, next action.

## Example

Feature `decision-engine-tuning`:
`.agents/specs/50-decision-engine-tuning-capability.md` → after approval `.agents/specs/50-decision-engine-tuning.md` → after approval `.agents/plans/50-decision-engine-tuning.md`. With unresolved `OPEN QUESTIONS`, remain at capability clarification; don’t create implementation code.
