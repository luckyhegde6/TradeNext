# Workflow: Deep Research

> Pluggable no-nested workflow. Agent: `deep-researcher`. Reuse `explore` + `general`. **No hallucination.** Not tested/verified unless run + observed.

## Skills

`deep-research` + `report` + `context7` + `websearch` + `webfetch` + `memory`. Plus `ecc-conventions`. `context7` for library docs; `websearch`/`webfetch` for current facts; `memory` for prior context; `report` for report shape. No invented. If Context7 unavailable/no match/error, say what wasn't checked; no retry after quota/sign-in. 

## Constraints

No nested; no `experimental.subagent_depth`. No auto git. No `.env*`. No secrets/PII in output. No package installs. No schema/package/env/prod. No production. No tested claim unless run + observed. Serialize shared; no shared-file parallel. Append unique `## Stream <id>` only where allowed. 

## Steps

1. **Clarify scope**: question, constraints, time, source types, output format; `question` if ambiguous. 
2. **Read state**: `git status`; relevant repo files; `memory` query; session `.agents/sessions/.../{decisions,flow}.md`. 
3. **Plan research**: sub-questions; source plan; what counts as evidence; what's unknown. No silent assumptions. 
4. **Gather**: repo (`read`/`glob`/`grep`/`git`); Context7 (library docs); `websearch` + `webfetch` (current); `memory`. Prefer primary sources; record source for each claim. No hallucination. 
5. **Cross-check**: compare sources; note conflicts; flag stale/unverified; separate observed fact vs inference. 
6. **Synthesize**: answer; citations; confidence; gaps; `unknown`/`not checked`. 
7. **Report** (`report`): cited report; no false impression; what wasn't checked. 
8. **Document**: append observations to `memory`; session `decisions.md`+`flow.md`; if repo docs changed, `doc-writer` mandatory. No auto git. 

## Output

Cited report + evidence + `unknown`/`not checked` + `Ruling` + blockers/next. Not claim verified unless run + observed. No hallucination.
