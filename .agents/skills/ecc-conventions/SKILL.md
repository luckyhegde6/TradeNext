---
name: ecc-conventions
description: Use when making TradeNext changes, matching repository conventions, validation, security, error handling, testing, integration, automation, documentation, subagent orchestration, or conventional-commit guidance.
license: MIT
metadata:
  audience: agents
  workflow: conventions
---

# ECC Conventions (TradeNext adaptation)

> Adapted from ECC `ecc-conventions` (MIT) for TradeNext. This is a convention reference, not a new workflow or permission grant. Stronger repo rules win: `.agents/RULES.md`, `.agents/rules/checklist.md`, `.agents/rules/spec-driven-development.md`, `.agents/security-checklist.md`, `.agents/pre-commit-workflow.md`, `.agents/code-hygiene.md`, `.agents/linear-history.md`, `.agents/skills/docs-workflow/SKILL.md`, and explicit user approval.

## Overview

Smallest complete change wins; no speculative features; no duplicate workflows; no extra skills. Canonical skills live in `.agents/skills/<name>/SKILL.md` (format A); do not create `.opencode/skills`.

## When to Use

- Making TradeNext changes and matching existing structure/style.
- Adding features following established patterns.
- Writing/updating tests matching project conventions.
- Preparing a conventional-commit message **only when user explicitly requests committing**; never auto-commit, push, PR, merge, or deploy.
- Adding/updating a skill, agent mapping, workflow, integration, automation/hook, or docs entry.

## Tech Stack

- **Framework**: Next.js 16 App Router; Node.js runtime for Prisma/auth API routes (`export const runtime = "nodejs"`).
- **Language**: TypeScript 5.9.3 strict; no `any`; `unknown` + narrowing; explicit return types on exported functions; parse numeric strings.
- **Styling**: Tailwind CSS 4.x; responsive; no business logic in UI.
- **Database**: Prisma 7 + PostgreSQL/TimescaleDB; existing `prisma`; no `new PrismaClient` outside established setup; no client-side Prisma.
- **NSE**: server-side proxy only; `nseFetch(path, qs)`; never call NSE from client.
- **Validation**: Zod 4 at trust boundaries; safe defaults; `safeInt`/`parseInt` guards.
- **Testing**: Jest 30 + Testing Library; Playwright; `npm run test` alone; no tested claims unless run.
- **Logging**: pino `logger` from `@/lib/logger`; no production `console.log`; no secrets/PII.
- **Wiring**: `.agents/skills`, `.agents/agents`, `.agents/commands`, `.opencode/opencode.json`, `.agents/AGENT-SKILL-MATRIX.md`.
- **Library facts**: use repo docs + Context7 when available; read `node_modules/next/dist/docs` for Next.js 16; don't invent APIs.

## Architecture

- `app/` = pages + API routes; API routes orchestrate; no routes calling routes; no business logic in UI.
- `lib/services/` = business logic; `lib/nse/` + `lib/nse-client.ts` = NSE; `lib/` = shared; `prisma/` = schema/migrations/seed; `e2e/` = Playwright.
- Server components don't import Prisma; data via API/services; nodejs runtime for Prisma/auth; UI renders data.
- **Feature work is spec-driven**: read state → spec → human approval → plan → implement → verify → document. Trivial typo/import/comment fixes may skip spec only if documented. No schema/package/env/prod without explicit permission.

## Code Style

### Naming

| Element | Convention |
|---------|------------|
| Utility files | kebab-case (`cache.ts`) |
| Components | PascalCase (`DataTable.tsx`) |
| Skills/agents/commands | kebab-case |
| Functions/variables | camelCase |
| Types/interfaces | PascalCase |
| Constants | SCREAMING_SNAKE_CASE |

### Imports/exports

Match surrounding files. TradeNext uses `@/lib`, `@/app`, etc.; no new style. Order: React, external libs, `@/lib`, local. No dead code; remove orphaned imports/vars/functions; don't delete pre-existing dead code. Match existing export style; no new mixed pattern.

### TypeScript

- strict; don't disable checks; no `any`; no unjustified assertions; no `console.log`.
- `unknown` for external APIs + type guards; safe numeric parsing; no raw SQL interpolation; parameterized Prisma.
- Non-critical background work: `.catch` + warn; don't break main response.

## Validation, Security, Error Handling

**Preserve validation/security/error handling; never weaken checks.**

- Validate all external input with Zod; request/response schemas; no unvalidated params; no silent failures.
- Auth: NextAuth; httpOnly/secure/sameSite; no localStorage user data; `auth()` + role; admin server-side; no client-only auth.
- Secrets: no hardcoded passwords/keys/tokens; no `.env*` commits; no client/`NEXT_PUBLIC_*` secrets; no secrets/PII in logs/errors; sanitize user content; no raw SQL; no path traversal; no XSS; CSRF; no `--no-verify` unless intentional; Netlify secret scan remains.
- Sensitive ops need explicit permission: DB modifications/migrations/data changes, `.env*`, package installs, auth/admin, production, process kills. Only kill processes started; never kill port 4096/DB/system.
- Prisma: no `migrate reset --force`, no `db drop` without explicit consent; no schema/package/env/prod changes here; safe `migrate dev`, `db push`, `generate` only with repo rules/permission; destructive CLI block STOP → INFORM → EXPLAIN → VERIFY → WAIT.
- Errors: try/catch; meaningful server log; safe fallback; no empty catch; no swallowed validation/security; don't leak internals; safe client messages; preserve error contracts. Source `console.error` + rethrow adapts to `logger.error(...)` + safe default/safe error; rethrow safe error only if caller expects.
- API output: generic client error (e.g. `NextResponse.json({ error: "Service unavailable" }, { status: 502 })`); full error server-side only.

### Error example

```typescript
try {
  const result = await riskyOperation()
  return result
} catch (error) {
  logger.error({ msg: "Operation failed", error: error instanceof Error ? error.message : String(error) })
  return { ok: false, error: "Service unavailable" }
}
```

## Testing

- **Jest**: `lib/__tests__/*.test.ts`, component `__tests__`; clear mocks `beforeEach`; deterministic; validation/error/edge; no test weakening; no test edits unless intentionally adding/updating.
- **Playwright**: `e2e/*.spec.ts`; stable role/text; no brittle CSS; cross-browser + mobile; no live NSE assertions; responsive/dark when applicable.
- **No TDD requirement from this skill**; follow repo TDD/QA when requested. **Not tested** unless commands run; say not tested/not verified.

### Verification (honest reporting)

```bash
npm run test
npx tsc --noEmit
npm run lint
npm run quickbuild
```

- `npm run test` alone; not chained with `;`. UI: Playwright; demo login; 375/768/1920; dark/light; no console errors; cleanup started servers; never kill 4096.
- Docs/skill-only: inspect changed files; no code test claim; **not tested** unless run. No commits/push/PR.

## Commit Conventions

Only when user explicitly requests committing: **Conventional Commits**; `type(scope): description`; imperative; concise ~65 chars; one logical change. Types include `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `perf`, `ci`, `security`, `style`. Keep source `feat/fix/test/docs` valid; TradeNext allows extra. No secrets/junk; no `--no-verify` unless intentional; no auto push/PR/merge/deploy. Example: `docs(skills): adapt ecc-conventions for TradeNext`.

## Common Workflows

### Feature Development

Read state + canonical skills → spec + plan + human approval → smallest implementation preserving validation/security/error handling → tests for validation/error/edge → verify → document → no commit unless asked.

### Database Migration

Only with explicit permission; no schema change here. Create migration; update schema; generate/update types; backward-compatible; no destructive reset/drop; verify. Files `prisma/schema.prisma`, `prisma/migrations/*`. Not done by this skill.

### Add New Skill

1. Create `.agents/skills/<name>/SKILL.md`; no `.opencode/skills`; no duplicate; no extra skills; preserve source validation/security/error handling.
2. Description starts "Use when..."; no workflow summary in description; keywords; one excellent example; no narrative.
3. Update `.agents/AGENT-SKILL-MATRIX.md`; proper agent mappings; `.opencode/opencode.json` if wiring needed; docs-workflow; orchestration/integration/automation references as relevant.
4. No `experimental.subagent_depth`; no nested subagents here.

### Add New Agent

Create `.agents/agents/<name>.md`; update matrix; wire `.opencode/opencode.json` `agent:` if needed; update docs; no duplicate. Not done by this skill.

### Add Workflow Surface

Canonical skill first; command shim only for legacy slash compatibility. Update orchestration/integration/automation docs. No command created.

### Integration Workflow

- API contract route → service → DB consistent; zod; Prisma; UI types; no routes calling routes; no schema change without permission.
- Preserve contracts; regression tests; verify; no prod deploy; no package/env change.
- Update `.agents/agents/integrator.md`, matrix, docs-workflow, handoffs. See `integrator`.

### Subagent Orchestration

- No nested subagents here. General policy `.agents/agents/orchestrator.md`.
- ≥2 independent → decompose; parallel only if no shared file/ordering/shared decision; never same file parallel.
- Tier A parallel if provider permits; Tier B chunked sequential fallback always; never block Tier A; no retry loop; max 1 retry transient; no retry provider-blocked.
- Timeout budget before dispatch; record outcome; closed `provider-blocked | timeout | stalled | error | completed`; handoff in files; no auto git; no `experimental.subagent_depth`.
- Update `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/commands/orchestrate.md`, `.agents/handoffs/flow/agent-to-agent.md`. Load `ecc-conventions`.

### Automations / Hooks

- `.agents/hooks/` trigger-based automations; lightweight; no destructive hooks; no auto-commit/push; no secrets; no `.env*`; no prod; no silent failures; fail gracefully; preserve validation/security/error handling.
- Update `.agents/hooks/README.md` for guidance. No hook created. No `experimental.subagent_depth`. Scheduled/one-off Code Mode automations, when requested, preserve conventions and don't hide actions; no prod/schema/package/env.

### Address Review Feedback

Minimal edits; keep validation/security/error handling; no duplicate; not claim tested unless verified.

## Best Practices

### Do

- Existing patterns; `@/lib`; canonical `.agents/skills`; docs-workflow; security checklist; pre-commit.
- Surgical; no speculative; no extra skills; no duplicate; preserve validation/security/error handling; no silent failures; safe defaults; no secrets.
- Conventional commits only when requested; no auto git sensitive ops; report changed files + evidence; say not tested if not tested.

### Don't

- Don't create `.opencode/skills`; don't duplicate canonical skills; don't add extra skills.
- Don't skip tests for new code; don't weaken tests; don't claim tested without evidence.
- Don't `console.log`; don't expose internals; don't swallow errors; don't bypass validation/security.
- Don't modify `experimental.subagent_depth`; don't nest subagents here.
- Don't commit/push/PR/merge/deploy; don't change schema/package/env/prod.
- Don't deviate from established patterns without discussion.

## Quick Reference

| Need | Use |
|------|-----|
| Repo rules | `.agents/RULES.md`, `.agents/rules/checklist.md` |
| Spec/plan | `.agents/rules/spec-driven-development.md` |
| Security | `.agents/security-checklist.md`, `.agents/rules/checklist.md` |
| Pre-commit | `.agents/pre-commit-workflow.md`, `.agents/code-hygiene.md`, `.agents/linear-history.md` |
| Docs | `.agents/skills/docs-workflow/SKILL.md`, `.agents/skills/docs-updater/SKILL.md` |
| Skills | `.agents/skills/<name>/SKILL.md`, `.agents/AGENT-SKILL-MATRIX.md` |
| Orchestration | `.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/commands/orchestrate.md`, `.agents/handoffs/flow/agent-to-agent.md` |
| Integration | `.agents/agents/integrator.md`, `.agents/handoffs/flow/agent-to-agent.md` |
| Automations | `.agents/hooks/README.md` |

## Common Mistakes

- Keeping ECC JavaScript/relative-import/no-framework facts instead of TradeNext facts.
- Creating duplicate `.opencode/skills` or extra skills instead of canonical `.agents/skills`.
- Claiming tested without running tests; not reporting not tested.
- Weakening zod/auth/admin/secrets/Prisma checks or swallowing errors.
- Auto-committing/pushing/PR/merge/deploy or touching schema/package/env/prod.
- Modifying `experimental.subagent_depth` or nesting subagents.
- Batching next skill; this task is `ecc-conventions` only.

<!-- Source: ECC ecc-conventions (MIT); adapted for TradeNext. Not a claim of testing. -->
