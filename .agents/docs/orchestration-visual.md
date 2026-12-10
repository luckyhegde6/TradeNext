# Orchestration Visuals

> Mermaid views of `.agents/orchestration-loop.md`. GitHub-safe: every label with specials is quoted. Harness docs only; **not tested**.

## 1. Dispatch lifecycle

One dispatch = one narrow objective + explicit file scope + timeout budget. Tier A (parallel subagents) is preferred, but every stream must have a Tier B (chunked sequential inline) path.

```mermaid
flowchart TD
  A["User request"] --> B["Capability probe<br/>one read-only dispatch"]
  B -->|"Tier A works"| C["Dispatch subagents<br/>parallel, disjoint files"]
  B -->|"provider-blocked"| D["Report once<br/>switch to Tier B"]
  C --> E["Monitor<br/>budget + liveness"]
  E --> G{"Closed outcome?"}
  G -->|"completed"| H["Verify output + file diffs"]
  G -->|"timeout / stalled / error"| I["Max 1 retry<br/>then Tier B"]
  G -->|"provider-blocked"| J["No retry<br/>Tier B inline"]
  H --> K{"Verified?"}
  K -->|"yes"| L["Mark dispatch row done"]
  K -->|"no"| I
  I --> M["Respawn pending<br/>bounded timeout"]
  D --> N["Chunked sequential inline"]
  M --> N
```

## 2. Scenario to agent routing

Left of `/` in the harness table is the requested ECC role; the right side is the TradeNext agent used when the role is not wired.

```mermaid
flowchart LR
  S["Request scenario"] --> F["Feature development"]
  F --> F1["orchestrator + plan<br/>+ tdd + code-writer<br/>+ qa + doc-writer"]
  S --> R["Deep research"]
  R --> R1["explore"]
  S --> U["UI builder"]
  U --> U1["ux-designer"]
  S --> E["E2E tester"]
  E --> E1["e2e-agent"]
  S --> EF["E2E feature dev"]
  EF --> EF1["e2e-agent + code-writer"]
  S --> D["DB migration"]
  D --> D1["devops"]
  S --> B["Bug analysis"]
  B --> B1["bug-hunter"]
```

## 3. Fallback path

A missing specialist falls back to the general-purpose agent with broader permission, never broader authority.

```mermaid
flowchart TD
  A["Requested specialized agent"] --> B{"Available?"}
  B -->|"yes"| C["Dispatch specialist"]
  B -->|"no"| D["Use general agent"]
  D --> E["Same safety gates<br/>no auto git<br/>no merge or deploy<br/>no production<br/>no .env*<br/>no package/schema/env/prod<br/>without approval"]
  C --> E
  E --> F{"Gate respected?"}
  F -->|"yes"| G["Proceed"]
  F -->|"no"| H["blocked<br/>+ owner + next"]
```

## 4. Safety gates

Merge and deploy are user-only. Secrets and PII are stopped and redacted, never copied. Package, schema, and env changes need explicit approval.

```mermaid
flowchart TD
  A["Agent action"] --> B{"Sensitive?"}
  B -->|"PR merge or deploy"| C["DENY<br/>user-only"]
  B -->|"production"| D["DENY<br/>unless explicit user approval"]
  B -->|"git write"| E["DENY<br/>only on explicit user request"]
  B -->|"secret or PII"| F["STOP + redact<br/>never copy"]
  B -->|"package / schema / env"| G["ASK<br/>explicit approval"]
  B -->|"read-only, tests"| H["ALLOW"]
```

## 5. Master-todo completion loop

A subagent appends its stream outcome + changed files; the orchestrator verifies output and file diffs before marking the dispatch row done. Pending items are respawned with a bounded timeout, max 1 retry.

```mermaid
sequenceDiagram
  participant O as Orchestrator
  participant S as Subagent
  participant T as master-todo.md
  O->>T: Append dispatch row (stream id, agent, budget)
  O->>S: Dispatch with timeout
  S->>T: Append Stream section (outcome + changed files)
  S-->>O: Background result
  O->>O: Verify output + file diffs
  alt Verified
    O->>T: Mark dispatch row done (strike through)
  else Pending or failed
    O->>S: Respawn pending items (max 1 retry)
  end
  Note over O,S: Never retry provider-blocked
```

## 6. Config-integrity guard

Every `.opencode/opencode.json` edit is re-parsed, reloaded, and re-checked: `.env*` deny intact, `gh pr merge` deny present, no `experimental.subagent_depth`.

```mermaid
flowchart TD
  A["Edit .opencode/opencode.json"] --> B["Validate JSON<br/>node -e JSON.parse"]
  B -->|"valid"| C["opencode reload"]
  B -->|"invalid"| D["Fix with fix-json-ctrl.js<br/>or minimal manual edit"]
  D --> B
  C --> E["Re-read config"]
  E --> F{".env* deny intact?"}
  F -->|"yes"| G["Also confirm<br/>no experimental.subagent_depth<br/>gh pr merge deny"]
  F -->|"no"| D
```

## Sources

`.agents/orchestration-loop.md` · `.agents/master-todo.md` · `.agents/rules/secrets-and-pii.md` · `.agents/AGENT-SKILL-MATRIX.md` · `.opencode/opencode.json`
