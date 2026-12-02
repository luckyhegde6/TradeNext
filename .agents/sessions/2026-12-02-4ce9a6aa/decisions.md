# Decisions — PR #172 merge-conflict resolution

## D1. Task scope

**Decision:** Fix merge conflicts on PR #172 (`fix/admin-ai-monitoring-defects` → `main`) by checking `main` — merge `origin/main` into the PR branch and resolve conflicts; no rebase rewriting, no feature changes.

- *Context:* User asked "fix the conflicts by checking main". `gh pr view 172` reports `mergeable=CONFLICTING`, `mergeStateStatus=DIRTY`, base `main`, head `fix/admin-ai-monitoring-defects`. Branch already pushed; working tree clean.
- *Why this approach:* A merge commit preserves both sides' history and keeps review simple; rebase would rewrite already-pushed PR commits (force-push) — not requested. Repo rule (Lesson): work on the open PR's head branch, not a new branch. PR base conflicts are resolved against `origin/main` (not stale local `main`).
- *Impact:* Conflicted files only; no app-code changes beyond what's needed to reconcile both sides. No schema/packages/env changes. No merge/deploy of the PR itself.

## D2. What counts as "done"

**Decision:** Conflicts resolved + `npx tsc --noEmit` clean + targeted Jest green + `npm run lint` 0 errors + `npm run quickbuild` success. Push only with user confirmation (repo: "agents never auto-push/merge"; policy "care with what is hard to undo"). Since user explicitly asked to fix PR conflicts, ask before pushing the resolution.

- *Context:* Ponytail minimal; verification-before-completion skill; repo pre-commit discipline.

## D3. Conflicts were doc-only; both sides additive

**Decision:** Keep both sides in merged docs; remove conflict markers; no app-code reconciliation needed. In YAML frontmatter keep a single side per key (PR #172 branch wins for `branch`/`pr`; main's v3.61.5 info preserved in `feature`/body). `.agents/CHANGELOG.md` had a duplicated v3.61.4 row after additive merge → removed the branch duplicate, kept main's v3.61.5 + chain.

- *Evidence:* conflicted files all `.agents/*`, `AGENTS.md`, `HANDOFF.md`, `Primer.md`, `Lessons.md`, `agent-memory.md`; no `lib/`/`app/`/`prisma/` conflicts.

## D4. `npx tsc --noEmit` failure was pre-existing/environmental; resolved via `npm ci`

**Decision:** Not caused by this merge; not "fixed" by editing `prisma.config.ts`. Initially local `node_modules/prisma` = `8.0.0-rc.34` vs `package.json` `prisma@^7.10.1` (`prisma.config.ts` + `package.json` match `origin/main`). **User approved `npm ci`.** After clean reinstall + `prisma generate`, `npx tsc --noEmit` clean + `check-tsc-baseline` 0/0. (An initial `npx tsc`/baseline run raced `prisma generate` → transient +192; not persisted.) Real gates `npm run lint`, `npm run test`, `npm run quickbuild` green.

**User approved:** `npm ci`; commit + push merge to update PR #172. No PR merge; no force-push.

## Transparency

- No prod/DB mutations. No `.env*` changes. No package installs. No PR merge. No force-push.
