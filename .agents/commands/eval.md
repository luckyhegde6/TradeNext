# Eval Command

> Evaluate an implementation against acceptance criteria with explicit evidence.

## Usage

```
/eval [criteria or feature]
```

## Workflow

1. **Define criteria** from the spec/plan (weights optional):

```
1. [Criterion] - must/weight
2. ...
```

2. **Grade each criterion** with a grader type:
   - Binary (pass/fail) - feature completion, bug fix
   - Scalar (0-100) - performance, quality
   - Rubric (category scores) - comprehensive review
3. **Collect evidence** per criterion: command + output, test name, screenshot, API response.
4. **Score**: weighted average when weights are given.
5. **Report** pass/fail + breakdown + what must change.

## Report Format

```markdown
## Evaluation Report
### Overall: PASS/FAIL (Score: X/100)
| Criterion | Score | Weight | Evidence |
|-----------|-------|--------|----------|
| ... | ... | ... | ... |

### Evidence
- Criterion: test/command → result

### Recommendations
- ...
```

## Rules

- No evidence, no pass. Unrun checks are `NOT RUN`, not `PASS`.
- Load the `eval-harness` skill for grader details.
- No auto git; no `.env*`; no package/schema/env/prod changes.
