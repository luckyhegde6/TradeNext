# Capability Plan (SRS) — [Feature Name]

> Produced by `product-capability` **before** spec/plan. Translates PRD intent / roadmap ask / product discussion into an implementation-ready SRS-style capability contract.
> Save to `.agents/specs/NN-<feature>-capability.md`. Reference from spec `.agents/specs/NN-<feature>.md` + plan `.agents/plans/NN-<feature>.md`.
> **Do not invent product truth.** Mark unresolved questions explicitly. Separate user-visible promises from implementation details. Call out fixed policy vs architecture preference vs open. Flag conflicts with existing repo constraints.

## CAPABILITY

One-paragraph restatement:
- who the user/operator is
- what new capability exists after this ships
- what outcome changes

## CONSTRAINTS

Fixed rules, invariants, boundaries:
- business rules
- scope boundaries
- invariants
- trust boundaries
- data ownership
- lifecycle transitions
- rollout / migration requirements
- failure and recovery expectations

## IMPLEMENTATION CONTRACT

- **Actors**
- **Surfaces** (routes, pages, commands, APIs, worker tasks, admin UI)
- **States and transitions**
- **Interfaces / inputs / outputs** (signatures, zod shapes, event payloads; exact where known)
- **Data model implications** (existing Prisma reuse vs new; no schema change without explicit permission)
- **Security / policy constraints** (auth, RBAC, validation, secrets, NSE server-side proxy, no `.env*`, no package/schema/env/prod without permission)
- **Observability / operator requirements** (logging, audit, monitoring, health)

## NON-GOALS

What this lane explicitly does not own.

## OPEN QUESTIONS

Blockers or product decisions still required. If none: `none`.

## HANDOFF

- `ready for direct implementation` | `needs architecture review first` | `needs product clarification first`
- Next TradeNext lane: `spec-driven-development` → `writing-plans` → implement → verify → `docs-workflow` / `docs-updater`. No nested subagents; no `experimental.subagent_depth`; no auto git; no package/schema/env/prod.
