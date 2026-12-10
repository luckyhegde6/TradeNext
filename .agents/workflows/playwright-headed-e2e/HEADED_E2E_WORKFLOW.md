# Playwright Headed E2E Workflow — start → reproduce → verify → capture → clean up

> Companion to `.agents/docs/playwright-e2e.md`, `.agents/docs/playwright-debug.md` and the
> `playwright-e2e` / `playwright-debug` / `playwright-cli` skills. Use after any UI/UX change
> and before merge/PR. Demo/admin credentials live in `@AGENTS.md` and env vars — do not
> copy them into new docs. **No deploy; not tested by this doc pass.**

## 0. Prepare

1. `git status` and confirm you own the dev server you are about to start/stop. **Never kill port 4096** (OpenCode UI) or DB ports.
2. Start the app: `npm run local` (or `npm run dev`) and wait for `http://localhost:3000`.
3. Log in as the demo user (and admin only for admin flows). The suite's `auth.setup.ts` writes `playwright/.auth/demo.json`; the `chromium-logged-out` project is the only one without it.

## 1. Commands and where to run them

| Goal | Command | Where |
|------|---------|-------|
| Watch the browser drive one flow | `npx playwright test --headed` | local, dev server up |
| One spec / one browser | `npx playwright test e2e/<file>.spec.ts --project=chromium --headed` | local |
| Watch, filter, step, re-run | `npm run test:e2e:ui` (Playwright UI Mode) | local |
| Full committed regression suite | `npm run test:e2e` | local or CI (`npx playwright test`) |
| Diagnose failure | `npx playwright show-report` · `npx playwright show-trace test-results/<dir>/trace.zip` | local |
| One-off snapshot | `npx playwright-cli snapshot --filename=.playwright-cli/snapshots/test.yaml` | local; **always** `--filename` |

## 2. Project matrix + quirks (do not silently change)

- `setup` logs in; `chromium` / `firefox` / `webkit` run at desktop **1440×900** with demo storage state; `chromium-logged-out` runs `login.spec.ts` only; `Mobile Chrome` (Pixel 5) runs `responsive.spec.ts` only.
- 1440×900 exists because the header nav is `hidden xl:flex` and Firefox measures scrollbar-inclusive width; at 1280×720 the nav never renders there.
- `workers: CI ? 1 : 2`, `retries: CI ? 2 : 1` — the Next dev server is single-threaded; heavy screener scans starve parallel SSR.
- `navigation.spec.ts` is serial and uses `Promise.all([waitForURL(..., { waitUntil: 'commit' }), click({ noWaitAfter: true })])` — do not revert to `load`.
- WebKit drops `fill()` on controlled `<input type="number">`: click → `ControlOrMeta+a` → `Delete` → `pressSequentially()` → `toHaveValue`.
- Never assert live NSE values (marquee renders `null` when slow); assert containers/contracts instead.

## 3. Verification checklist for the changed UI

- [ ] Loading, empty, error and data states observed in the headed run.
- [ ] Responsive check at 375 / 768 / 1920 px; dark mode if the change touches themed styles.
- [ ] Zero browser console errors and zero unexpected HTTP 4xx in the trace.
- [ ] Before/after screenshots attached as PR evidence (`.agents/rules/checklist.md` "Bugfix & Feature Evidence").
- [ ] `git status` clean of junk: delete root `*.yaml`, screenshots, `dev-server.log`; kill only the dev server you started.

## 4. CI parity

`.github/workflows/playwright.yml` runs on push/PR to `main|master`: TimescaleDB service (the migration needs the `timescaledb` extension, plain Postgres is not enough) → `npm ci` (postinstall emits the contract) → `npx prisma db migrate` → seed → `npx playwright install --with-deps` → `npx playwright test`. The report is an artifact for 30 days and is published to GitHub Pages on `main` pushes. CI env uses workflows-defined placeholders only.

## 5. Fallback when a run is red or flaky

1. Reproduce once in UI Mode (`--ui`), step through the failing assertion and read console + network.
2. If it is dev-server load starvation (timeouts during SSR/navigation), re-run the single spec with one project/one worker before changing code.
3. If it is a genuine regression, write the failing assertion first, fix the root cause once, then re-run the exact command that failed.
4. Never delete an assertion, raise a timeout to hide slowness, or use `test.skip` as a fix. If blocked, record `blocked` + owner + exact question + evidence in `.agents/master-todo.md` and ask via `question`.

## Sources

`.agents/docs/playwright-e2e.md` · `.agents/docs/playwright-debug.md` · `playwright.config.ts` · `e2e/*.spec.ts` · `.github/workflows/playwright.yml` · `.agents/rules/checklist.md`
