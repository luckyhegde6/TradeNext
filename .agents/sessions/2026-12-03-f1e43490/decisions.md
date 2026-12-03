# Decisions — PR #175 merge-conflict resolution (2026-12-03)

## D1. Task scope

**Decision:** On `fix/daily-no-hold-picks` (PR #175 → `main`, "make daily picks BUY/SELL only"), merge `origin/main` (includes merged PR #173 v3.63.0 + PR #172 v3.62.0 + PR #171 v3.61.5 + PR #170) and resolve conflicts; no rebase/force-push; no app-code changes beyond reconciliation; no PR merge.

- *Context:* User noted PR #173 merged; `gh pr view 175` → `mergeable=CONFLICTING`, `mergeStateStatus=DIRTY`, base `main`, head `fix/daily-no-hold-picks`. `origin/main...` = `22 3`. User: "pull ... PR #175 and fix and resolve conflicts."
- *Impact:* Conflicted files only. No schema/packages/env. No production deploy.

## Transparency
- No prod/DB mutations. No `.env*`. No package installs. No PR merge. No force-push.
