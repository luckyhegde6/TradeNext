# Workflow: E2E Feature Development

> Pluggable no-nested workflow. Agent: `e2e-feature-developer`. Adapt `e2e-agent` + `code-writer` + `tdd-guide`. Reuse `orchestrator`, `code-writer`, `doc-writer`, `ux-designer`, `e2e-agent`, `qa`, `devops`, `gh-helper`, `integrator`, `tdd-guide`, `bug-hunter`, `explore`, `general`. Not tested unless run + observed.

## Skills

Feature: `spec-driven-development` + `writing-plans` + `subagent-driven-development` + `executing-plans` + `test-driven-development` + `verification-before-completion` + `docs-workflow` + `gh` + `cloudflare-security-audit`. E2E: `playwright-e2e` + `playwright-debug` + `playwright-cli`. Plus `ecc-conventions`. No nested; `subagent-driven-development`/`executing-plans` top-level `orchestrator`. `spec-driven-development` repo rule. 

## Constraints

No nested; no `experimental.subagent_depth`. No auto git. No `.env*`. No package installs. No schema/package/env/prod without explicit approval. No production. No `rm -rf`. No destructive Prisma. No test weakening. No tested claim unless run + observed. Serialize shared; no shared-file parallel. No auto `gh` push/merge/PR. Only kill processes started. No live NSE asserts. 

## Steps

1. **Read state** + `git status` + session. 
2. **Spec + plan** approval (`spec-driven-development` + `writing-plans`); no schema/pkg/env/prod without approval. 
3. **TDD + E2E test-first** (`test-driven-development` + `playwright-e2e`): smallest failing test + e2e first; watch fail; minimal; green; no weakening. 
4. **Orchestrate** (`subagent-driven-development` + `executing-plans`): top-level `orchestrator`; no nested; reuse `code-writer` + `tdd-guide` + `e2e-agent` + `qa` + `ux-designer` + `integrator` + `doc-writer`. 
5. **Implement feature + tests** smallest; preserve contracts/security. 
6. **E2E verify** (`e2e-tester`): `npm run test:e2e`; `playwright-debug`; `playwright-cli`; cross-browser + mobile; states; responsive; dark/light; no console errors. 
7. **Verify** `npx tsc --noEmit`, `npm run test` alone, `npm run lint`, `npm run quickbuild`, `npm run test:e2e`. `verification-before-completion`. Not claim tested without observed. 
8. **Security** `cloudflare-security-audit`. 
9. **Docs** `docs-workflow` + `doc-writer`. 
10. **PR** `gh` + `gh-helper` requested/no merge; no auto. 

## Output

Changed files + test evidence + `Ruling` + blockers/next; not tested unless run + observed.
