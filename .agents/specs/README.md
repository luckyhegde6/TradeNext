# `.agents/specs` — Specs + Capability Plans

Feature work is spec-driven (`.agents/rules/spec-driven-development.md`). Before spec/plan, PRD intent is converted to an SRS-style **capability plan** by `product-capability`.

## Artifacts

| Artifact | Path | Template |
|----------|------|----------|
| Capability plan (SRS) | `.agents/specs/NN-<feature-name>-capability.md` | `.agents/templates/capability-template.md` |
| Feature spec | `.agents/specs/NN-<feature-name>.md` | `.agents/templates/spec-template.md` |
| Implementation plan | `.agents/plans/NN-<feature-name>.md` | `.agents/templates/plan-template.md` + `writing-plans` |

`NN` = sequential per directory/branch; same number across capability plan + spec + plan. Specs/capability plans are never deleted. Fill ALL sections; N/A only with justification. Human approval required before proceeding. No invented product truth; `OPEN QUESTIONS` explicit. No schema/package/env/prod without permission; no nested subagents; no `experimental.subagent_depth`; no auto git.
