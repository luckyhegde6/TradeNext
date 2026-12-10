# Update Docs Command

> Alias of `/docs-update` - kept for ECC command parity.

## Usage

```
/update-docs [scope]
```

## Behavior

Run the same workflow as `.agents/commands/docs-update.md`: mandatory repo documentation updates after an implementation (AGENTS.md version row, `.agents/CHANGELOG.md` + detail subfile, TODO, Primer, agent-memory, Lessons, swagger/OpenAPI if API changed, session memory).

## Workflow

1. `git status` + `git diff --stat`.
2. Load `docs-updater` + `docs-workflow`.
3. Apply the docs matrix from `/docs-update`.
4. Verify: links/paths exist, mermaid labels with specials are quoted, no secrets.
5. If docs are not updated, the task is NOT complete.

## Constraints

- No auto git; no `.env*`; no secrets; no package/schema/env/prod changes.
- Not tested unless run and observed.
