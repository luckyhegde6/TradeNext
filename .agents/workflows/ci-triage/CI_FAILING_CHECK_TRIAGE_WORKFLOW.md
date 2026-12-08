# CI Failing-Check Triage Workflow — observe → map → reproduce → fix → re-run → document

> Read-only triage of a red GitHub check, then the smallest fix in the mapped local command.
> Repo checks: `.github/workflows/{quality-gate,netlify-function-size,playwright,security,deploy,changelog,performance}.yml`.
> `gh-helper` is requested-only and never pushes, merges or deploys. **Not tested by this doc pass.**

## 0. Gather evidence first

```
git status --short
git branch --show-current
gh pr checks                       # if gh is unavailable, read the Actions UI via webfetch
gh run list --branch <branch> --limit 10
gh run view <run-id> --log-failed
```

Copy the exact failing check name, job name, command and first error line into the session
`flow.md`. Do not skim past a 404/429/500 body, an `awk` warning count or a zip size — each
names the gate that failed.

## 1. Check → local reproduction map

| GitHub check / job | Local reproduction | Notes |
|--------------------|--------------------|-------|
| Quality Gate / `context-budget` | `node scripts/dev-checks/check-doc-sizes.mjs` | Node built-ins only; no `npm ci` needed |
| Quality Gate / `tsc-baseline` | `node scripts/dev-checks/check-tsc-baseline.mjs`, then `npx tsc --noEmit` | baseline is "exact" — report prod errors separately |
| Quality Gate / `quality-gate` — tests | `npm run test` **alone** (CI: `npm run test -- --watchAll=false --passWithNoTests`) | Windows cmd quirk: never chain with `;` |
| Quality Gate / `quality-gate` — build gate | `npm run quickbuild` | clean build must be **0** warnings excluding `npm warn`; CI uses `awk` because `grep` exits 1 on zero matches under `bash -e` |
| Quality Gate / forbidden patterns | grep for `new PrismaClient` in `app/` and `NEXT_PUBLIC_` secret-like env | fix at the boundary, do not add an exclude to hide it |
| Quality Gate / Swagger + logger | `app/api/openapi/route.ts` must exist; server code must use `lib/logger` | update OpenAPI when a route contract changes |
| Netlify Function Size | `npx --yes @netlify/build` + `node scripts/dev-checks/check-function-size.mjs` | see `.agents/workflows/netlify-function-size/FUNCTION_SIZE_WORKFLOW.md` |
| Playwright Tests | TimescaleDB + `npm ci` + `npx prisma db migrate` + seed + browsers + `npx playwright test` | headed/UI locally; see `.agents/workflows/playwright-headed-e2e/HEADED_E2E_WORKFLOW.md` |
| Security Scan | `npm audit --omit=dev --audit-level high`, Trivy SARIF, grep-based security lint, TruffleHog only-verified | no secrets in diff; keep `SECRETS_SCAN_OMIT_PATHS` current |
| Deploy | `main` push / Quality Gate `workflow_run`; `quickbuild` + Netlify action | **user-only** — never re-run or force a deploy as an agent |
| Update Changelog | `main` push / merged PR close | CI commits its own changelog; agents do not auto-changelog |
| Performance | see `.github/workflows/performance.yml` for the exact job | reproduce the named command locally before changing code |

## 2. Triage loop

1. **Classify:** real regression, environment/flake, or missing evidence. A retry is not a diagnosis.
2. **Reproduce locally** with the exact command from the table. If it cannot be reproduced, record `blocked` + owner + next action; ask the user via `question` rather than guessing.
3. **Fix the root cause once**, in shared code where possible; keep validation, security, error handling and tests intact. Never disable a gate, raise a threshold, add a skip, use `git commit --no-verify`, or edit a test just to make CI green.
4. **Re-run** the failing command, then the full gate set it belongs to (`npx tsc --noEmit`, `npm run test` alone, `npm run lint`, `npm run quickbuild`, Playwright as applicable).
5. **Attach evidence** (command + output, before/after) to the PR/handoff; apply `docs-updater` and add a `Lessons.md` entry for a new failure pattern.

## 3. Ruling / fallback

- Missing specialist → general agent with the **same** gates; no broader authority.
- Provider blocked or timeout → no retry of `provider-blocked`; at most one bounded retry for a transient error, then Tier B chunked sequential inline.
- Ambiguous failure → `blocked/needs_context` with the exact question and evidence; orchestrator asks the user.
- All merges, pushes and deploys remain user-controlled (D9).

## Sources

`.github/workflows/` · `.agents/rules/checklist.md` · `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md` · `.agents/orchestration-loop.md` · `ecc-conventions` · `gh` skill
