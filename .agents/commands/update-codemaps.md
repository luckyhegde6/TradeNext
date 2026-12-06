# Update Codemaps Command

> Regenerate architecture/codemaps for TradeNext using archify/graphify when available.

## Usage

```
/update-codemaps [area]
```

## Workflow

1. Read the current maps (`docs/`, `graphify-out/` when present) and the changed code.
2. Prefer installed tooling:
   - `graphify` skill - codebase knowledge graph (`graphify-out/`)
   - `archify` / `design-diagram` - architecture, flow, sequence diagrams (standalone HTML or mermaid)
3. Do not install packages. If archify/graphify are not installed, update the markdown map manually from the actual code.
4. Keep each map focused (< 500 lines) with a last-updated date and verified file paths.
5. Validate mermaid: quote labels with specials (`A["text<br/>more"]`).

## Output

- Updated map file(s) under `docs/` (or the agreed location)
- Summary: what changed, which modules/edges were added or removed

## Constraints

- No auto git; no `.env*`; no secrets; no package/schema/env/prod changes.
- Not tested unless the generated artifacts were opened/validated.
