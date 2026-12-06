# Workflow: Feature Development

> Pluggable no-nested workflow. Agent: `feature-developer`. Reuse `orchestrator`, `code-writer`, `doc-writer`, `ux-designer`, `e2e-agent`, `qa`, `devops`, `gh-helper`, `integrator`, `tdd-guide`, `bug-hunter`, `explore`, `general`. Not tested unless run + observed.

## Skills

`spec-driven-development` (repo rule `.agents/rules/spec-driven-development.md`) + `writing-plans` + `subagent-driven-development` + `executing-plans` + `test-driven-development` + `verification-before-completion` + `docs-workflow` + `gh` + `cloudflare-security-audit`. Plus `ecc-conventions`. No nested; `subagent-driven-development`/`executing-plans` for top-level `orchestrator`. 

## Constraints

No nested; no `experimental.subagent_depth`. No auto git. No `.env*`. No package installs. No schema/package/env/prod without explicit approval. No production. No `rm -rf`. No destructive Prisma. No test weakening. No tested claim unless run + observed. Serialize shared; no shared-file parallel. No auto `gh` push/merge/PR; `gh-helper` requested/no merge. Commit/push/PR only on explicit request; merge/deploy user-only.

## Steps

1. **Read state**: `git status`; read `@HANDOFF.md` → `.agents/handoffs/active/latest.md` → `@Primer.md` → `@Lessons.md` → `.agents/session-todos.md`. Create session `.agents/sessions/<YYYY-MM-DD>-<hash8>/{decisions.md,flow.md}` before code. `memory` query. No clobber. 
2. **Spec** (`.agents/rules/spec-driven-development.md`, template `.agents/templates/spec-template.md`): create `.agents/specs/<n>-<feature>.md`; get **human approval**. No spec → not feature. 
3. **Plan** (`writing-plans`, template `.agents/templates/plan-template.md`): create `.agents/plans/<n>-<feature>.md`; get **human approval**. Feature plan `docs/designDoc/ph<NN>-<feature>-design.md` with mermaid (quote labels with specials). No schema/package/env/prod without approval. 
4. **Execution model** (`subagent-driven-development` + `executing-plans`): top-level `orchestrator` decomposes; independent streams parallel only if no shared file/ordering/shared contract; shared serialized; no nested; reuse `code-writer`, `tdd-guide`, `qa`, `e2e-agent`, `doc-writer`, `integrator`, `bug-hunter`, `explore`, `general`, `devops`, `gh-helper`. Tier A/B per `orchestration-loop.md`. This agent no-nested. 
5. **TDD** (`test-driven-development`): smallest failing test first; watch it fail; minimal code; refactor green; preserve validation/security/error handling; no test weakening. Reuse `tdd-guide`. 
6. **Implement**: smallest complete change; match conventions (`ecc-conventions`); no speculative; no schema/pkg/env/prod without approval. 
7. **E2E**: `e2e-agent`/`qa` (`e2e-tester`, `e2e-feature-development`); Playwright; no live NSE asserts. 
8. **Verify** (`verification-before-completion`): `npx tsc --noEmit`, `npm run test` **alone**, `npm run lint`, `npm run quickbuild`, `node scripts/dev-checks/check-doc-sizes.mjs`, `git diff`, `git status`. UI Playwright. Not claim tested without observed output. 
9. **Security** (`cloudflare-security-audit`): no secrets; `.env*` deny; zod; auth/admin; no XSS; no raw SQL; no `console.log`. 
10. **Docs** (`docs-workflow` + `docs-updater`): mandatory repo updates; `doc-writer`. `AGENTS.md` row + `.agents/CHANGELOG.md` + detail subfile, `TODO.md`, `Primer.md`, `agent-memory.md`, `Lessons.md`, `HANDOFF.md`, `.agents/session-todos.md`, session `decisions.md`+`flow.md`, Swagger if API changed, `README` if user-facing. Not complete until docs updated. 
11. **PR** (`gh`): `gh-helper` only requested; no auto `gh` push/merge/PR; no merge. Commit/push/PR only on explicit request. Clean hygiene; no junk; no `.env*`; `git diff --check`. 

## Reuse

No duplicate agent/skill; no nested. `orchestrator` dispatches reused agents; created agent doesn't. 

## Output

Changed files + evidence + `Ruling` + blockers/next; `not tested` unless run + observed.
