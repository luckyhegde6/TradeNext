# Verify Command

> Run the verification loop and report evidence - no success claim without observed output.

## Usage

```
/verify [scope]
```

## Workflow

Run, in order, and capture output:

1. `npx tsc --noEmit` - typecheck (compare against the known baseline, never claim new errors are pre-existing without evidence)
2. `npm run test` - Jest (run alone, never chained with `;`)
3. `npm run lint` - ESLint
4. `npm run quickbuild` - production build (blocks Netlify deploys)
5. E2E when UI changed: `npm run test:e2e`
6. Docs: `node scripts/dev-checks/check-doc-sizes.mjs` when docs changed
7. `git diff --check` + `git status` - whitespace/junk/secrets review

## Report Format

```markdown
## Verification Report
| Check | Status | Evidence |
|-------|--------|----------|
| tsc | PASS/FAIL | ... |
| Jest | PASS/FAIL | X/Y suites, A passed / B skipped / C failed |
| lint | PASS/FAIL | 0 errors / N warnings |
| quickbuild | PASS/FAIL | N/N pages |
| e2e | PASS/FAIL/SKIPPED | ... |

### Action items
- ...
```

## Rules

- Status is `FAIL` when a command was not run (`NOT RUN`) - never mark untested as pass.
- Do not weaken tests or skip checks to get green.
- No auto git; no package/schema/env/prod changes; no `.env*`.
