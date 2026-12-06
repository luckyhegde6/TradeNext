# Refactor Clean Command

> Find dead code, duplicates and unused exports - propose first, delete only approved items.

## Usage

```
/refactor-clean [scope]
```

## Workflow

### 1. Detect (existing tools only)

```bash
npx tsc --noEmit
npm run lint
```

Plus `grep` for references. Do not install knip/depcheck/ts-prune.

### 2. Assess each candidate

- All references grepped (imports, dynamic imports, string usage)
- Public API? tests? git history?
- Risk: SAFE / CAREFUL / RISKY

### 3. Propose

```markdown
## Refactor Candidates
| Item | Evidence | Risk | Suggested action |
|------|----------|------|------------------|
```

Wait for approval before removing anything.

### 4. Apply approved items

One category at a time (unused imports → private functions → exports → files → duplicates). After each batch run `npx tsc --noEmit`, targeted Jest, `npm run lint`.

### 5. Report

Removed / consolidated / remaining-for-review, with verification output.

## Rules

- Never delete pre-existing dead code without explicit approval.
- No new dependencies; no package installs; no auto git.
- No `.env*`; no secrets; no schema/env/prod changes.
