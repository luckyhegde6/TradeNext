# Test Coverage Command

> Analyze coverage gaps and add meaningful tests - coverage is a metric, not a goal.

## Usage

```
/test-coverage [scope]
```

## Workflow

1. Run: `npm run test:coverage` (Jest `--coverage`).
2. Read the summary + uncovered lines for the scope.
3. Prioritize gaps:

| Code type | Target |
|-----------|--------|
| Financial/tax logic | 100% |
| Auth/security | 100% |
| Core services | 80%+ |
| Utilities | 90% |
| UI components | 70% |

4. For each gap, write a test that asserts behavior (happy path + edge + error), not just line execution.
5. Run targeted tests; report before/after.

## Report Format

```markdown
## Coverage Report
| File | Before | After | Missing |
|------|--------|-------|---------|

### Tests added
- `lib/__tests__/x.test.ts` - behavior covered

### Remaining gaps
- ...
```

## Rules

- No test weakening; no snapshot-only tests.
- Test locations: `lib/__tests__/`, `app/**/__tests__/`.
- No auto git; no `.env*`; no package/schema/env/prod changes.
