# Agent ↔ Skill ↔ Command Mapping Matrix

Maps TradeNext's agents to the skills they load and the commands that invoke them. Extensible — add rows as new skills/agents/commands land.

## Legend

- **Agent**: `.agents/agents/<name>.md` profile (also wired in `.opencode/opencode.json` `agent:`)
- **Skill (canonical, format A)**: `.agents/skills/<name>/SKILL.md` — single source of truth for humans and LLMs (may include `references/` assets). OpenCode may still discover skills from configured locations, but repo-canonical content lives in `.agents/skills`.
- **Command**: `/name` in `.agents/commands/<name>.md` (wired in `opencode.json` `command:`)

## Core matrix

| Agent | Primary skill | Related skills | Command(s) | Trigger |
|-------|--------------|----------------|------------|---------|
| **build** (primary) | — | all | — | main work |
| **orchestrator** (primary) | — | docs-workflow, docs-updater, ecc-conventions, change-impact, unified-memory, agent-introspection-debugging, verification-loop, module-governance, module-regression, test-collaboration, eval-harness, mcp-dependency-review, docs-governance, deep-research, verification-before-completion, writing-skills, skill-host-compat | `/orchestrate` | ≥ 2 independent workstreams; subagent health; agent self-debug; verification; cross-module regression; no nested; no `experimental.subagent_depth` |
| **plan** | docs-workflow | docs-updater, ecc-conventions | `/plan` | before features |
| **review** | bug-finder | playwright-debug, ecc-conventions, change-impact, skill-host-compat | `/code-review` | pre-commit / PR |
| **tdd** | bug-finder | ux-enhancer, playwright-debug, ecc-conventions, change-impact, eval-harness, test-collaboration, module-regression, verification-loop, verification-before-completion | `/tdd` | test-first features; formal evals; TEST-ID registry; downstream regression; no test weakening |
| **explore** | — | deep-research, docs-governance, module-governance | — | codebase questions; read-only research; no auto git; no nested |
| **code-writer** | ecc-conventions | docs-workflow, docs-updater, shell, superpowers, ponytail, self-heal, gh, api-design, backend-patterns, change-impact, frontend-patterns | — | smallest complete TradeNext code change; proper `read`/`edit`/`write`/`shell`/`execute`/`skill`/`question`; `memory`/`filesystem`/`sequential-thinking`; required MCPs; `ask`; no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent`; no `experimental.subagent_depth`; no auto `gh` push/merge/PR |
| **coding-security** | coding-standards + security-review | cloudflare-security-audit, api-design, backend-patterns, frontend-patterns, ecc-conventions; `.agents/security-checklist.md`, `.agents/rules`; handoffs `code-writer`, `code-reviewer`, `devops`, `gh-helper` | — | coding + security stream `coding-security`; no `.opencode/skills`; no nested; no `experimental.subagent_depth`; no auto git; no package/schema/env/prod; no `.env*`; no auto `gh` push/merge/PR |
| **gh-helper** | gh | shell, ecc-conventions, bug-finder, ecc-contribution-review, skill-host-compat, writing-skills, cloudflare-security-audit, verification-loop | — | GitHub/Git diff review + verification; requested only; never merges PRs; never pushes; no auto `gh` push/merge/PR; no merge; no auto git; no `.env*`; no package/schema/env/prod; no nested `subagent`; no `experimental.subagent_depth`; no `.opencode/skills` |
| **doc-writer** | docs-updater | docs-workflow, ecc-conventions, change-impact, unified-memory, docs-governance, module-governance, verification-loop, verification-before-completion, skill-host-compat | `/docs-update` | after every implementation; docs-governance routing + read-only audit; no duplicate docs; no auto git |
| **wiki-publisher** | wiki-creator | docs-updater | `/wiki-publish` | docs changed → wiki sync |
| **bug-hunter** | bug-finder | docs-updater, playwright-debug, change-impact, agent-introspection-debugging, module-regression, test-collaboration, verification-loop | `/find-bugs` | bugs/contract audits; agent self-debug; downstream regression; no test weakening |
| **ux-designer** | ux-enhancer | bug-finder, playwright-debug, frontend-patterns | `/ux-audit` | UI/UX audit/enhance |
| **qa** | playwright-e2e | playwright-debug, playwright-cli, ecc-conventions, change-impact, skill-host-compat, test-collaboration, module-regression, verification-loop, eval-harness, verification-before-completion | — | test execution, cross-browser validation; TEST-ID registry; downstream regression; verification report; no test weakening; no claim tested unless run |
| **e2e-agent** | playwright-e2e | playwright-debug, playwright-cli, playwright (MCP), frontend-patterns | — | user flow validation, responsive |
| **code-reviewer** | — | bug-finder, playwright-debug, ecc-conventions, api-design, backend-patterns, change-impact, verification-loop, module-regression, test-collaboration, cloudflare-security-audit, mcp-dependency-review, verification-before-completion | — | code quality + security review; verification; downstream regression; no test weakening |
| **devops** | — | server-log-analysis, ecc-conventions, change-impact, mcp-server-patterns, mcp-dependency-review, verification-loop, cloudflare-security-audit, verification-before-completion | — | deployment, CI/CD, infra; MCP dependency review (read-only, no package installs); verification; no prod without permission; no auto git |
| **deploy-agent** | netlify-deploy-debug | server-log-analysis | — | Netlify deployment diagnostics & lifecycle (status/logs/deploys via Netlify CLI + MCP, function-size deploy failures) |
| **integrator** | nse-integration | ecc-conventions, api-design, backend-patterns, change-impact, module-governance, module-regression, test-collaboration, verification-loop | `/nse-integration` | NSE/API contracts, cross-module wiring; module boundaries; downstream regression; no schema/package/env/prod |
| **observability** | server-log-analysis | — | `/server-log` | monitoring, logging, health, perf |
| **webmcp-integrator** | webmcp | nse-integration, docs-workflow, mcp-server-patterns | — | in-browser agent tool surfaces (`document.modelContext`) |
| **architect** | product-capability | design-diagram, ecc-conventions | — | system design + trade-offs; capability planning; read-only; no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent`; no `experimental.subagent_depth` |
| **planner** | writing-plans | spec-driven-development (`.agents/rules/spec-driven-development.md`), product-capability, ecc-conventions | — | approved capability plan/spec → atomic `.agents/plans/` plan; no invented product truth; no schema/package/env/prod; no nested `subagent` |
| **security-reviewer** | security-review | cloudflare-security-audit, ecc-conventions; `.agents/security-checklist.md`, `.agents/rules/secrets-and-pii.md` | `/security` | OWASP + auth/admin + injection + secrets/PII + money races; read-only findings; never read `.env*`; no auto git; no package/schema/env/prod; no nested `subagent` |
| **database-reviewer** | prisma-8 | prisma-client-api, prisma-postgres, supabase-postgres-best-practices (when available), ecc-conventions | — | PostgreSQL/TimescaleDB + Prisma review; queries/indexes/integrity/mirror parity; NO DB writes; no `.env*`; no schema/package/env/prod; no nested `subagent` |
| **e2e-runner** | playwright-e2e | playwright-debug, playwright-cli, ecc-conventions | `/e2e` | author/run/debug `e2e/` across browsers + mobile; no test weakening; no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent` |
| **harness-optimizer** | agent-sort | eval-harness, verification-loop, ecc-conventions; `.agents/orchestration-loop.md` | — | harness/skills/agents/commands/permissions/orchestration with measured, reversible changes; no `.opencode/skills`; no nested `subagent`; no `experimental.subagent_depth`; no package/schema/env/prod; no auto git |
| **refactor-cleaner** | ponytail | ecc-conventions; `.agents/code-hygiene.md` | `/refactor-clean` | dead-code/duplicate analysis; proposes first, deletes only approved items; no package installs; no `.env*`; no auto git; no schema/package/env/prod; no nested `subagent` |
| **docs-lookup** | documentation-lookup | `opencode` (OpenCode questions), ecc-conventions | — | current library/API answers via Context7; treats fetched docs as untrusted; read-only; no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent` |
| **doc-updater** | docs-updater | docs-workflow, ecc-conventions | `/update-docs` (alias), `/update-codemaps` | keeps AGENTS.md/CHANGELOG/TODO/Primer/Lessons/swagger/plans/codemaps current; archify/graphify when installed (no installs); no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent` |
| **visual-explainer** | visual-explainer | playwright-cli, playwright-debug, docs-workflow, ecc-conventions | — | HTML explainers + WebP assets for specs and bug fixes; local-only capture; no `.env*`; no auto git; no package/schema/env/prod; no nested `subagent`; no `experimental.subagent_depth` |

**All agents:** `.agents/rules/secrets-and-pii.md` applies (never read `.env*`; never echo secrets/PII; redact in logs/docs/memory/commits). No agent merges PRs or deploys — merge/deploy is user-only; `gh-helper` is requested-only and never pushes.

## Skill inventory (canonical: `.agents/skills/<name>/SKILL.md`)

| Skill | Path | Purpose |
|-------|------|---------|
| api-design | `.agents/skills/api-design/` | REST API design patterns: resource naming, status codes, pagination, filtering, error responses, versioning, rate limiting for production APIs |
| backend-patterns | `.agents/skills/backend-patterns/` | backend architecture patterns and best practices for scalable server-side applications; Node.js, Express, Next.js API routes, data access, caching, background jobs |
| audit-logging | `.agents/skills/audit-logging/` | audit logging patterns and implementation guidance |
| bug-finder | `.agents/skills/bug-finder/` | hunt/reproduce/verify bugs and layer contract mismatches |
| daily-recommendations | `.agents/skills/daily-recommendations/` | daily recommendations domain workflow |
| docs-updater | `.agents/skills/docs-updater/` | mandatory repo doc updates after changes |
| docs-workflow | `.agents/skills/docs-workflow/` | umbrella: plans + wiki + repo docs |
| frontend-patterns | `.agents/skills/frontend-patterns/` | modern frontend patterns for React/Next.js: component composition, state management, data fetching, performance optimization, forms, accessibility; use when building or reviewing React/Next.js components, state, or render performance |
| ecc-contribution-review | `.agents/skills/ecc-contribution-review/` | prepare an ECC skill contribution for maintainer review; observations + evidence; `require_review` not approval; compiler does not verify claims; wired on `gh-helper` |
| skill-host-compat | `.agents/skills/skill-host-compat/` | host-compat gate for Codex/Cursor skill copies (Claude-only substitutions, frontmatter keys, `.agents/skills`); run before skill PR; no `.opencode/skills`; wired on `gh-helper` |
| writing-skills | (superpowers runtime `writing-skills`; no canonical `.agents/skills` duplicate; no `.opencode/skills`) | skill authoring TDD (RED/GREEN/REFACTOR); `Use when…` description; name/description rules; no nested `subagent`; wired on `gh-helper` |
| spec-driven-development | `.agents/skills/spec-driven-development/SKILL.md` | mandatory feature workflow: `product-capability` → approved `.agents/specs/NN-<feature>-capability.md` → approved `.agents/specs/NN-<feature>.md` → `writing-plans` `.agents/plans/NN-<feature>.md`; `OPEN QUESTIONS` blocks; no invented product truth; no schema/package/env/prod; no nested; no auto git |
| verification-loop | `.agents/skills/verification-loop/` | verification report (build/types/lint/tests/security/diff; target acceptance; no claim without run + observed); wired on `gh-helper` |
| ecc-conventions | `.agents/skills/ecc-conventions/SKILL.md` | TradeNext-adapted ECC conventions (`name: ecc-conventions`): matching repo conventions, style, validation, security, error handling, testing, integration, automation, documentation, subagent orchestration, conventional-commit guidance; canonical `.agents/skills/ecc-conventions/SKILL.md`, no duplicate, no `.opencode/skills`, no `experimental.subagent_depth` |
| nse-integration | `.agents/skills/nse-integration/` | NSE/TradingView integration (nseFetch, caching, historical/backtest chain) |
| playwright-cli | `.agents/skills/playwright-cli/` | exploratory browser automation CLI (+ references) |
| playwright-debug | `.agents/skills/playwright-debug/` | Inspector/UI Mode/Codegen/Trace/HTML report debugging |
| playwright-e2e | `.agents/skills/playwright-e2e/` | committed e2e suite (`e2e/`, `npm run test:e2e`) |
| prisma-client-api | `.agents/skills/prisma-client-api/` | Prisma client API usage patterns |
| prisma-database-setup | `.agents/skills/prisma-database-setup/` | Prisma/database setup guidance |
| prisma-driver-adapter-implementation | `.agents/skills/prisma-driver-adapter-implementation/` | Prisma driver adapter implementation |
| prisma-postgres | `.agents/skills/prisma-postgres/` | Prisma + Postgres specifics |
| self-heal | `.agents/skills/self-heal/` | self-heal/self-improve workflows |
| server-log-analysis | `.agents/skills/server-log-analysis/` | server log triage/clean/format and incident playbooks |
| ux-enhancer | `.agents/skills/ux-enhancer/` | UI/UX audit and enhancement |
| webmcp | `.agents/skills/webmcp/` | WebMCP (`document.modelContext`) tool design and integration |
| wiki-creator | `.agents/skills/wiki-creator/` | publish/maintain GitHub wiki pages |
| gh | `.agents/skills/gh/` | GitHub CLI workflow (PR create/review conventions, learnings) |
| shell | `.agents/skills/shell/` | Windows cmd.exe shell workflow — quoting/pipe traps (use `grep`/`read`/`glob` tools on output files) |
| design-diagram | `.agents/skills/design-diagram/` | architecture/workflow/sequence/data-flow/class/ERD diagrams as standalone HTML (dark+light themes) |
| graphify | `.agents/skills/graphify/` | codebase knowledge graph (god nodes, community detection) → `graphify-out/` artifacts |
| hallmark | `.agents/skills/hallmark/` | high-design, pro-typography HTML page builder (self-hosted fonts) |
| matt-pocs | `.agents/skills/matt-pocs/` | time-boxed POC spikes (smoke + timing, VERDICT.md, deploy gated on verdict) |
| mcp-server-patterns | `.agents/skills/mcp-server-patterns/` | Build MCP servers with Node/TypeScript SDK — tools, resources, prompts, Zod validation, stdio vs Streamable HTTP; use Context7 or official MCP docs for current API; no package installs |
| netlify-deploy-debug | `.agents/skills/netlify-deploy-debug/` | Netlify deploy-log triage: stages, contexts, branch/commit, safe preview triggers, plugin/env/size failures |
| ponytail | `.agents/skills/ponytail/` | minimal-code style — smallest implementation, nothing speculative |
| superpowers | `.agents/skills/superpowers/` | productive rhythm: small steps, verify-before-claim, commit, hand off |
| taste | `.agents/skills/taste/` | visual taste — professional, clean, responsive, accessible UI |
| unslop | `.agents/skills/unslop/` | human-sounding writing style (anti-AI-slop, varied prose) |
| impeccable | `.agents/skills/impeccable/` | UX-polish audit (states, responsive, dark mode, a11y, fixes) |
| cloudflare-security-audit | `.agents/skills/cloudflare-security-audit/` | pre-commit/pre-PR static security audit of web-exposed code (XSS, serverless, AI calls) |
| change-impact | `.agents/skills/change-impact/` | evidence-backed pre-change impact analysis + post-implementation planned-vs-actual diff reconciliation (code, data/schema, interfaces, tests, docs, release/rollback; unknowns `unverified`); read-only; cross-module/high-risk + database migrations + public interfaces + auth + deployment; not a duplicate workflow |
| unified-memory | `.agents/skills/unified-memory/SKILL.md` | durable cross-harness memory; reconcile with TradeNext `.agents`, existing `memory` MCP, `.agents/session-todos`, `.agents/handoffs`, `.agents/sessions`, `agent-memory.md`, `Lessons.md`, `.agents/master-todo`; **no ECC Memory Vault unless existing**; no secrets; no auto git; no package/schema/env/prod; no nested; no `experimental.subagent_depth` |
| visual-explainer | `.agents/skills/visual-explainer/SKILL.md` | HTML explainers with compressed WebP screenshots under `docs/explainers/` for every spec and bug fix (before/after); local production build only, never production writes; no package installs (Chromium canvas conversion); repo-internal, never served; no `.env*`; no auto git |

## Command inventory

| Command | Agent | Purpose |
|---------|-------|---------|
| `/docs-update` | doc-writer | mandatory repo doc updates |
| `/wiki-publish` | wiki-publisher | publish wiki pages |
| `/find-bugs` | bug-hunter | bug hunt + contract audit |
| `/ux-audit` | ux-designer | UI/UX audit/enhance |
| `/nse-integration` | — (template/skill-backed) | NSE API integration patterns |
| `/orchestrate` | orchestrator | decompose → dispatch → monitor → handoff (Tier A/B) |
| `/server-log` | observability | server log triage/clean/format |
| `/security` | security-reviewer | OWASP + secrets/PII + auth/admin security review |
| `/e2e` | e2e-runner | author/run/debug Playwright e2e |
| `/refactor-clean` | refactor-cleaner | dead-code/duplicate analysis (propose first) |
| `/verify` | qa | verification loop (tsc, Jest, lint, quickbuild, docs) |
| `/eval` | qa | acceptance-criteria evaluation with evidence |
| `/test-coverage` | tdd | Jest coverage gaps + meaningful tests |
| `/update-docs` | doc-writer | alias of `/docs-update` |
| `/update-codemaps` | doc-updater | archify/graphify codemaps when available |
| `/tdd`, `/code-review`, `/build-fix`, `/plan`, `/pre-commit-check` | build/tdd/review/plan | existing flows |

## Adding a new skill (canonical policy)

1. Create `.agents/skills/<name>/SKILL.md` (YAML frontmatter: `name`, `description`; optional `metadata`, `allowed-tools`) and any `references/` assets.
2. **Do not** create duplicate skills under `.opencode/skills`. If OpenCode requires local discovery wiring, mirror/copy only via explicit tooling config — `.agents/skills` remains source of truth.
3. Create/update the owning agent profile (`.agents/agents/<name>.md`) and command (`.agents/commands/<name>.md`) as needed.
4. Wire into `.opencode/opencode.json` (`agent:` / `command:` sections) if bindings are required; `.agents/skills` is auto-discovered, so canonical skills need no duplicate wiring, never create `.opencode/skills`, never add `experimental.subagent_depth`.
5. Update this matrix + `@AGENTS.md` (and relevant docs/rules); update orchestration (`.agents/agents/orchestrator.md`, `.agents/agents/orchestrator-health.md`, `.agents/commands/orchestrate.md`, `.agents/handoffs/flow/agent-to-agent.md`), integration (`.agents/agents/integrator.md`, `/nse-integration`/`nse-integration`), and automation (`.agents/hooks/README.md`, no hooks created) references as relevant — without duplicating canonical content. Load `ecc-conventions` (`.agents/skills/ecc-conventions/SKILL.md`).

## DAILY vs LIBRARY trim plan (summary)

Evidence-backed in-repo trim plan produced by `agent-sort`: keep DAILY skills
(`ecc-conventions`, `docs-workflow`, `docs-updater`, `shell`, `superpowers`, `ponytail`,
`bug-finder`, `api-design`, `backend-patterns`, `frontend-patterns`, `nse-integration`,
`prisma-client-api`, `playwright-e2e`, `playwright-debug`, `netlify-deploy-debug`,
`security-review`, repo rules/harness/hooks/commands) always loaded; retain the rest as
reachable LIBRARY (not always-loaded, not deleted). No batch imports, no
`.opencode/skills`, no nested subagents, no `experimental.subagent_depth`, no package or
schema/env/prod changes. Full evidence and tables: `.agents/docs/agent-sort-trim.md`.

### VERIFICATION (honest; not tested)
- Evidence observed read-only: `git status`, `git rev-parse HEAD`, reads of `.opencode/opencode.json`, `.agents/agents/orchestrator.md`, `.agents/AGENT-SKILL-MATRIX.md`, `.agents/orchestration-loop.md`, `.agents/skills/docs-workflow/SKILL.md`, `.agents/agents/doc-writer.md`, `package.json`, `next.config.ts`, `tsconfig.json`, `jest.config.cjs`, `playwright.config.ts`, `netlify.toml`, `prisma/schema.prisma`, `.agents/skills` listing, `.agents/commands` listing, `.agents/rules` listing, `.githooks`, `.agents/hooks/README.md`; `grep` `experimental.subagent_depth`/`skill-library`.
- **Not tested / not verified:** no `npm run test`, `npm run test:e2e`, `npx tsc --noEmit`, `npm run lint`, `npm run quickbuild`, no Playwright; no JSON-schema live validation claim beyond targeted `read` + `grep`; no hook runtime; no app-code edit; no schema/package/env/prod; no `.env*`; no DB; no `prisma` writes; no auto git; no nested; no `experimental.subagent_depth`; no `.opencode/skills`; no batch imports. **Open questions:** confirm provider Tier A/B live; confirm `prisma-8` preconditions before any Prisma 8 work (no package/schema/env/prod approval); confirm OpenCode V1 vs V2 key shape live before tool-wiring changes.
