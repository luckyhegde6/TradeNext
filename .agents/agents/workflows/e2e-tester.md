# Workflow: E2E Tester

> Pluggable no-nested workflow. Agent: `e2e-tester`. Adapt `e2e-agent` + `qa`. Not tested unless run + observed.

## Skills

`playwright-e2e` + `playwright-debug` + `playwright-cli`. Plus `ecc-conventions`. `playwright`/`chrome-devtools` MCP. Canonical `.agents/skills`; no `.opencode/skills`; no duplicate. 

## Constraints

No nested; no `experimental.subagent_depth`. No auto git. No `.env*`. No package installs. No schema/package/env/prod. No production. No `rm -rf`. No test weakening. No tested claim unless run + observed. Serialize shared; no shared-file parallel. No auto `gh` push/merge/PR. Only kill processes you started; never port 4096/DB. No asserting live NSE values. 

## Steps

1. **Read state** + `git status`. 
2. **Understand scope**: user flows, selectors, projects, data. 
3. **Run committed suite**: `npm run test:e2e`; cross-browser Chromium/Firefox/WebKit + mobile; `npm run test` alone for unit. Start dev server if needed; only kill started. 
4. **Verify**: loading/error/empty; responsive 375/768/1920; dark/light; zero console errors; stable role/text locators; no brittle CSS; no live NSE asserts. 
5. **Diagnose failures** (`playwright-debug`): trace-first `npx playwright show-report` → trace, `npx playwright show-trace test-results/<dir>/trace.zip`, UI Mode `npm run test:e2e:ui`, Inspector `npx playwright test --debug`, `npx playwright codegen`. Handoff `bug-hunter`. 
6. **No test weakening**; no tested claim unless run + observed. 
7. **Docs** `doc-writer`. No auto git. 

## Output

Per-project results + evidence + `Ruling` + blockers/next; not tested unless run + observed.
