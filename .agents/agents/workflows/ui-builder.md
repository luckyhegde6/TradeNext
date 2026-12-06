# Workflow: UI Builder

> Pluggable no-nested workflow. Agent: `ui-builder`. Adapt `ux-designer`. Not tested unless run + observed.

## Skills

`ux-designer` + `taste` + `impeccable` + `hallmark` + `playwright` + `unslop`. Plus `ecc-conventions`. Related `ux-enhancer`, `playwright-e2e`, `playwright-debug`, `playwright-cli`, `bug-finder`. `ux-designer` agent; `ux-enhancer` canonical skill; `playwright` MCP. Canonical `.agents/skills`; no `.opencode/skills`; no duplicate. 

## Constraints

No nested; no `experimental.subagent_depth`. No auto git. No `.env*`. No package installs. No schema/package/env/prod without approval. No production. No `rm -rf`. No test weakening. No tested claim unless run + observed. Serialize shared; no shared-file parallel. No auto `gh` push/merge/PR. Only kill processes you started; never port 4096/DB. 

## Steps

1. **Read state** + `git status`. Read touched component + callers + styles + tests. 
2. **Plan** minimal UX; reuse components; no new styling system; no business logic in UI. 
3. **Build** smallest complete UI; loading/error/empty states; responsive; dark/light; accessibility; match Tailwind; surgical. 
4. **Verify** Playwright (`playwright` MCP / `playwright-e2e` / `playwright-debug` / `playwright-cli`): start `npm run local` if needed; login demo; states; 375/768/1920; dark/light; interactions; zero console errors; `playwright-debug` trace/UI Mode/Codegen; no live NSE asserts. 
5. **E2E** `e2e-tester` / `e2e-agent` / `qa` for committed regression; no test weakening. 
6. **Verify** `npx tsc --noEmit`, `npm run test` alone, `npm run lint`, `npm run quickbuild`, `npm run test:e2e`. Not claim tested without observed. 
7. **Docs** `doc-writer` `docs-workflow`. No auto git. 

## Output

Changed files + UX audit + evidence + `Ruling` + blockers/next; not tested unless run + observed.
