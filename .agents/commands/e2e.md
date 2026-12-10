# E2E Command

> Author, run and debug end-to-end tests with Playwright.

## Usage

```
/e2e [flow or spec]
```

## Workflow

1. Read the flow + existing `e2e/` specs; reuse helpers/fixtures.
2. Author or update a spec using role/text locators (Codegen/Pick Locator when needed); no `waitForTimeout`.
3. Run targeted: `npx playwright test e2e/<spec>.ts --project=chromium`.
4. On failure or flake, diagnose with the `playwright-debug` skill:
   - Trace: `npx playwright show-report` → trace icon, or `npx playwright show-trace test-results/<dir>/trace.zip`
   - UI Mode: `npm run test:e2e:ui`
   - Inspector: `npx playwright test --debug e2e/<spec>.ts -g "title"`
5. Full suite for cross-cutting changes: `npm run test:e2e`.

## Rules

- Prefer role/text selectors; raw CSS last.
- Never assert live NSE values (prices/marquee/indices) - assert containers/contracts.
- Desktop viewport is 1440x900; WebKit number inputs need click → select-all → Delete → type.
- Capture artifacts: screenshot on failure, trace on retry, video when asked.
- Cleanup only dev servers you started; never kill port 4096 or DB ports; no root `*.yaml` junk.

## Report Format

```
E2E Results: passed X · failed Y · skipped Z · flaky W
Failures:
- spec:title - error
  trace: test-results/<dir>/trace.zip
```

## Constraints

- No test weakening; no `.env*`; no package/schema/env/prod changes; no auto git.
- Not tested unless the suite was run and observed.
