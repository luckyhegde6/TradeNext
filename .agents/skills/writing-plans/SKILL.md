---
name: writing-plans
description: Write implementation plans for an engineer who has not seen this codebase or this spec. Use when a capability plan + spec exist and you need an ordered, atomic, verifiable plan saved to `.agents/plans/`.
license: MIT
---

# Writing Plans — TradeNext wiring

Use the canonical `writing-plans` skill semantics; this repo adds **PRD-to-SRS capability planning** before planning.

## Required order

1. **PRD / product intent** (`.agents/PRD.md`, user request, roadmap, issue, discussion) exists.
2. **Capability plan (SRS)** — load `product-capability` (`.agents/skills/product-capability/SKILL.md`) first. Produce one reusable artifact saved to `.agents/specs/NN-<feature>-capability.md` (template `.agents/templates/capability-template.md`; output `CAPABILITY` / `CONSTRAINTS` / `IMPLEMENTATION CONTRACT` / `NON-GOALS` / `OPEN QUESTIONS` / `HANDOFF`). **Do not invent product truth; mark unresolved questions; flag conflicts with repo constraints.** Human approval before proceeding if `OPEN QUESTIONS` non-empty or handoff != `ready for direct implementation`.
3. **Spec** — `spec-driven-development` (`.agents/rules/spec-driven-development.md`) creates `.agents/specs/NN-<feature>.md` from `.agents/templates/spec-template.md`, referencing the capability plan. Human approval required.
4. **Plan** — this skill writes implementation plan saved to `.agents/plans/NN-<feature>.md` (not `docs/superpowers/plans/`; user preference for plan location overrides). Plan must reference capability plan + spec.

## Plan discipline (inherited)

- Write for an engineer who has not seen this codebase/spec; assume idiomatic code once exact interface + test are known. Document decisions: files, names/signatures, spec-pinned values, tests. Bite-sized tasks. DRY. YAGNI. TDD. Frequent commits only when user explicitly requests.
- **Scope check:** if spec covers multiple independent subsystems, split sub-project specs during brainstorming; one plan per subsystem; each plan produces working, testable software.
- **File structure:** map created/modified files + responsibility; small focused files; follow existing patterns; don't unilaterally restructure.
- **Task right-sizing:** smallest unit carrying own test cycle; fold setup/config/docs into owning task; independently testable deliverable.
- **Step granularity:** one action + checkable result (`Write failing test`, `Run it to verify it fails`, `Implement minimal code`, `Run tests`, `Commit` only when user requests). Verification step = command + expected output. Reference task Interfaces; don't repeat code.
- **Plan header:** `# [Feature Name] Implementation Plan`, `Goal`, `Architecture`, `Tech Stack`, `Spec`, `Capability Plan`, `Global Constraints`, `Review Focus`, plus TradeNext `.agents/templates/plan-template.md` sections. `writing-plans` default `docs/superpowers/plans/...` is overridden by TradeNext `.agents/plans/`.
- **Self-review:** spec coverage; no TBD; type consistency; Review Focus; proportion.
- **Execution handoff:** ask human to review plan + choose execution; no auto git; no nested subagents; no `experimental.subagent_depth`. Preserve validation/security/error handling.

## TradeNext repo rules

Load `ecc-conventions`. `.agents/specs` + `.agents/plans` + `.agents/templates`. No schema/package/env/prod changes without explicit permission. No `.opencode/skills`. No auto commit/push/PR/merge/deploy. After implementation, `docs-workflow` + `docs-updater` mandatory; feature plan `docs/designDoc/ph<NN>-<feature>-design.md` (mermaid quote labels with specials). Verify `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`; not tested unless run + observed.
