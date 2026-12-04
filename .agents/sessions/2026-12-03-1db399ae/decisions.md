# Decisions — PR #179 merge-conflict resolution (2026-12-03)

## D1. Task scope (user-chosen)

**Decision:** On `feature/prisma-8-upgrade` (PR #179 → `main`, "Prisma 8 scaffold + current-math Decision Engine"), merge `origin/main` (includes merged PR #175/#173/#172/#171/#170; main 24 ahead, branch 1 ahead) and resolve conflicts; no rebase/force-push; no PR merge.

- *User explicitly approved (choice "Resolve + npm ci Prisma 8"):* package install + **Prisma 8**; `npm ci`. **Still no DB migration / `prisma db migrate` / `prisma migrate` / no prod / no schema data change / no `.env*`.**
- *Impact:* Conflicted files only + reconciled `package.json`/`package-lock.json`; regenerated Prisma artifacts; no app-code changes beyond reconciliation.

## Note
Repo Spec 44 marks Prisma 8 implementation GATED (Option A/B + non-prod rehearsal). User explicitly approved Prisma 8 for PR #179 scope; **no DB migration/prod change performed**. Surface any remaining gates in final report.
