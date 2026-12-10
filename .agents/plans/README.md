# `.agents/plans` — Implementation Plans

Feature work is spec-driven (`.agents/rules/spec-driven-development.md`). Plans are produced by `writing-plans` **after** `product-capability` + spec.

## Artifacts

| Artifact | Path | Template |
|----------|------|----------|
| Capability plan (SRS) | `.agents/specs/NN-<feature-name>-capability.md` | `.agents/templates/capability-template.md` |
| Feature spec | `.agents/specs/NN-<feature-name>.md` | `.agents/templates/spec-template.md` |
| Implementation plan | `.agents/plans/NN-<feature-name>.md` | `.agents/templates/plan-template.md` |

Plan references capability plan + spec. Ordered atomic steps; each step has verification command; test strategy; risks; doc checklist. `NN` = sequential per directory/branch; same number across capability plan + spec + plan. Plans never deleted. Human approval required. No schema/package/env/prod without permission; no nested subagents; no `experimental.subagent_depth`; no auto git. After implementation, `docs-workflow` + `docs-updater`; feature plan `docs/designDoc/ph<NN>-<feature>-design.md` (mermaid quote specials).
