# Bugfix Workflow — investigate → RCA → fix → verify → document → ship

> Reusable flow for any bug/issue in TradeNext. Derived from the v3.61.5
> "Analysis unavailable / Request failed (500)" investigation
> (session `.agents/sessions/2026-11-30-ad75661/`). No new tooling required —
> uses `systematic-debugging`, `bug-finder`, `test-driven-development`,
> `verification-before-completion`, `docs-updater`, `gh` skills.

## 0. Before touching code
1. Read the injected docs at session start (`@HANDOFF.md` → `latest.md` → `@Primer.md` → `@Lessons.md` → `.agents/session-todos.md`).
2. `git status` / `git branch --show-current` / `git log --oneline -5`. Never overwrite someone else's work.
3. Create a fix branch from a clean base: `git checkout -b fix/<short-name>`.
4. Create session memory **before code**: `.agents/sessions/<YYYY-MM-DD>-<hash8>/{decisions.md,flow.md}` (rule: `.agents/rules/session-decisions-flow.md`).

## 1. RCA first — no fixes before this is done
1. **Read the error literally.** Copy the exact error strings, status codes and first failing line from the report/logs into `decisions.md`. Do not skim past a 429/404 body — it often names the exact endpoint/model.
2. **Reproduce.** Prefer raw API (`curl`) → browser (Playwright) → DB state. If external (paid API/provider), reproduce with a mocked boundary using the *exact* error string from the log.
3. **Trace backwards through every layer**, with file:line:
   `UI component → API route (status mapping) → service/orchestrator → provider/adapter → DB/cache`.
   Identify which layer converts a failure into the user-visible symptom (e.g. `status:"failed"` → HTTP 500).
4. **Compare with a working sibling.** Other call sites of the same helper usually reveal the missing guard (`modelFallbackChain(config?.model)` in 3 agents vs no primary in the 4th).
5. **Check recent changes** (`git log`, relevant changelog entries) — a previous partial fix may have moved the failure elsewhere.
6. **Write one hypothesis** in `decisions.md`: "X is the root cause because Y". Test it minimally before proposing a fix.
7. If you cannot explain the whole chain, say so and gather more evidence — do not guess.

## 2. Reproduce as a failing test (TDD)
1. Add a test in `lib/__tests__/` (or `app/components/*/__tests__/`) that fails on current code with the exact symptom.
2. Run it and **watch it fail for the expected reason** (`npx jest <file>`). A test that passes immediately proves nothing.
3. Mock only external boundaries (network, DB); assert on real behavior/status, never on mock internals.

## 3. Fix the root cause, once
1. Minimal change in shared code; no adjacent refactors, no speculative options.
2. Keep validation/security/error handling intact; do not convert a transport error into data.
3. Rerun the targeted test (GREEN), then all tests that touch the changed module.
4. If a fix fails twice, go back to step 1; after 3 failed fixes, question the architecture with the user.

## 4. Verify before claiming anything
Run the full gate set and record outputs in `flow.md`:
```
npx tsc --noEmit
npm run test                 # RUN ALONE (Windows cmd quirk)
npm run lint
npm run quickbuild           # Netlify deploys this same command
node scripts/dev-checks/check-doc-sizes.mjs
```
- For UI changes: start `npm run local`, verify with Playwright (login, states, responsive 375/768/1920, dark mode, console errors), then kill only the dev server you started (never port 4096).
- For API bugs: curl the original failing endpoint; confirm the new status/body.
- Capture before/after evidence (logs, API responses, screenshots) for the PR.

## 5. Document immediately (task is NOT done until this is complete)
- `AGENTS.md`: version-table row (date, summary, files, root cause) + `.agents/CHANGELOG.md` index row + `.agents/changelog/versions-v3.<minor>.md` detail section.
- `@Lessons.md`: new lesson with **Issue / Root Cause / Fix / Verify** — mandatory for every discovered bug pattern.
- `@Primer.md`, `@agent-memory.md`, `@HANDOFF.md`, `.agents/handoffs/active/latest.md`, `.agents/session-todos.md`, `TODO.md` if relevant.
- Session `decisions.md` + `flow.md` current.
- Swagger/OpenAPI if a route contract changed; README if user-facing behavior changed.

## 6. Pre-commit hygiene
```
git diff --check
git status                  # review EVERY changed/untracked file
node scripts/dev-checks/check-tsc-baseline.mjs
```
- Delete junk: root `*.yaml`, screenshots, `dev-server.log`, temp smoke scripts.
- No secrets/PII in diff, no `.env*` staged, no `console.log` in production code.
- Read `@Lessons.md` before commit.

## 7. Commit, push, PR (user-controlled)
```
git add <explicit files>
git commit -m "fix(ai): <what> — <why>"
git push -u origin <branch>
gh pr create --title "fix(ai): <title>" --body-file .pr-body.txt
```
- PR body follows `.github/PULL_REQUEST_TEMPLATE.md` (Review Ready / Diff Owner / Context Engineered / Impact) **plus RCA + before/after evidence + verification commands/outputs**.
- **Never merge or deploy without explicit user request.** Merge/deploy stay user-controlled (D9).

## Anti-patterns (do not repeat)
- Treating a provider-error *string* as model output because `directPrompt` returns failures instead of throwing.
- Skipping the configured primary model in a fallback chain.
- Calling a retry helper without the same config/model it is retrying.
- A JSON parser that default-fills fields and accepts `{"error":…}` as a valid analysis.
- Reporting "fixed" without a fresh test run (see `verification-before-completion`).
