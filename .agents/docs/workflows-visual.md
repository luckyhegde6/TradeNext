# Workflow Visuals

> Mermaid views of the operational runbooks in `.agents/workflows/`. GitHub-safe: every node
> label with specials is double-quoted; `<br/>` inside labels; no unquoted `|`, `+`, parentheses
> or arrows. Docs only — **not tested**. Companion: `.agents/docs/orchestration-visual.md`.

## 1. Workflow chooser

```mermaid
flowchart TD
  A["Change requested"] --> B{"What changed?"}
  B -->|"Prisma contract or DB"| P["Prisma-8 cutover workflow"]
  B -->|"Netlify bundle or function"| N["Function-size workflow"]
  B -->|"UI or UX"| E["Headed e2e workflow"]
  B -->|"Red GitHub check"| C["CI triage workflow"]
  B -->|"Multi-agent work"| O["ECC orchestration workflow"]
  P --> G["Same final gates<br/>types, tests, lint, build, docs"]
  N --> G
  E --> G
  C --> G
  O --> G
```

## 2. Prisma-8 cutover — gates and rollback

```mermaid
flowchart TD
  A["Spec 44 approval and backup"] --> B["Contract emit<br/>no DB"]
  B --> C["Parity per file<br/>db8.orm.public plus tests"]
  C --> D{"Parity gates green?"}
  D -->|"no"| C2["Fix root cause<br/>no test weakening"]
  C2 --> D
  D -->|"yes"| E["Non-prod rehearsal<br/>sign then plan then migrate"]
  E --> F{"Rehearsal verified?"}
  F -->|"no"| R["Restore backup<br/>record blocker"]
  F -->|"yes"| U{"Explicit user approval?"}
  U -->|"no"| W["Blocked<br/>owner plus next action"]
  U -->|"yes"| X["User performs production cutover"]
  X --> Y["Verify plus docs sweep"]
  R --> Z["Stop and explain<br/>no auto retry"]
```

Fallback: pooled or Accelerate URL for DDL → stop; contract marker mismatch → restore backup and re-verify; no approval → blocked, never an auto cutover.

## 3. Netlify function-size — measure and fallback

```mermaid
flowchart TD
  A["PR to main"] --> B["npm ci"]
  B --> C["npx --yes @netlify/build"]
  C --> D["check-function-size.mjs"]
  D --> E{"Every zip under 250 MB?"}
  E -->|"yes"| F["Gate green<br/>record sizes"]
  E -->|"no, oversized"| G["Find bundle cause<br/>tracing excludes or plugin or worker fns"]
  E -->|"no, no zips"| H["Fix the build first<br/>not the assertion"]
  G --> I["Smallest bundle change"]
  I --> C
  H --> C
  F --> J["Merge and deploy<br/>user only"]
```

Fallback: do not re-add the standalone prune patch from v3.59.1 — it broke Linux SSR; do not raise the 250 MB limit; do not run `prisma db migrate` in the build.

## 4. Headed e2e — verify and fallback

```mermaid
flowchart TD
  A["UI change"] --> B["Start dev server<br/>never kill port 4096"]
  B --> C["Demo login"]
  C --> D["npx playwright test --headed"]
  D --> E{"Assertion passed?"}
  E -->|"yes"| F["Check states, responsive, dark, console"]
  E -->|"no"| G["UI Mode step through<br/>report plus trace"]
  G --> H{"Flake or regression?"}
  H -->|"flake"| I["Rerun one spec one project"]
  H -->|"regression"| J["Failing assertion first<br/>fix root cause"]
  I --> D
  J --> D
  F --> K["Before after screenshots<br/>clean up server and junk"]
```

Fallback: WebKit number input → click, select all, delete, type; navigation timeouts → serial `waitUntil commit`; never skip or weaken a test.

## 5. CI failing-check triage

```mermaid
flowchart TD
  A["Red check"] --> B["gh pr checks<br/>gh run view --log-failed"]
  B --> C["Map check to local command"]
  C --> D["Reproduce with exact command"]
  D --> E{"Reproduced?"}
  E -->|"no"| F["Blocked plus owner plus next<br/>ask via question"]
  E -->|"yes"| G["Classify flake or real"]
  G --> H["Fix root cause once"]
  H --> I["Re-run failing command plus full gate set"]
  I --> J{"Green?"}
  J -->|"no"| G
  J -->|"yes"| K["Evidence and docs updater<br/>user merges"]
```

Fallback: never disable a gate, raise a threshold, skip a test or use no-verify; provider-blocked gets no retry.

## 6. ECC orchestration — dispatch and fallback

```mermaid
flowchart TD
  A["Read handoff, memory, todos"] --> B["Set timeout and stream id"]
  B --> C{"Two or more independent tasks?"}
  C -->|"yes"| D["Tier A parallel<br/>disjoint files"]
  C -->|"no"| E["Tier B inline"]
  D --> F["Monitor budget and liveness"]
  F --> G{"Closed outcome?"}
  G -->|"completed"| H["Verify output and file diffs"]
  G -->|"timeout or stalled"| I["One bounded retry"]
  G -->|"provider-blocked"| J["No retry<br/>Tier B inline"]
  I --> E
  H --> K{"Verified?"}
  K -->|"yes"| L["Append stream<br/>orchestrator merges"]
  K -->|"no"| I
  J --> E
  E --> L
```

Safety gates: no nested subagents, no `experimental.subagent_depth`, no shared-file parallel, no auto git, no merge or deploy, no production or schema or package or env changes without approval, no `.env*`.

## 7. Where to run each command

| Command | Location | Gate it satisfies |
|---------|----------|-------------------|
| `npx prisma contract emit` | local, CI, Netlify build | contract artifacts, no DB |
| `npx prisma db verify` | local or non-prod | contract marker plus schema |
| `npx prisma db sign` / `npx prisma migration plan` / `npx prisma db migrate` | non-prod rehearsal only | migration readiness; never on Netlify |
| `npx prisma db update` | disposable non-prod only | schema sync; never production |
| `npx tsc --noEmit` | local + CI | types |
| `npm run test` | local, alone; CI with watchAll false | Jest |
| `npm run lint` | local | ESLint |
| `npm run quickbuild` | local + CI + Netlify | production bundle |
| `node scripts/dev-checks/check-doc-sizes.mjs` | local + CI, no install | injected context budget |
| `node scripts/dev-checks/check-tsc-baseline.mjs` | local + CI | TS baseline |
| `npx --yes @netlify/build` | local + function-size CI | Netlify bundle |
| `node scripts/dev-checks/check-function-size.mjs` | local + function-size CI | 250 MB limit |
| `npx playwright test --headed` | local, dev server up | visual verification |
| `npm run test:e2e:ui` | local | step-through debugging |
| `npx playwright show-report` / `npx playwright show-trace` | local | failure evidence |
| `gh pr checks` / `gh run view --log-failed` | local or Actions UI | CI evidence |
| merge, deploy, production migration | user only | final authority |

## Sources

`.agents/workflows/prisma8-migration/PRISMA8_CUTOVER_WORKFLOW.md` · `.agents/workflows/netlify-function-size/FUNCTION_SIZE_WORKFLOW.md` · `.agents/workflows/playwright-headed-e2e/HEADED_E2E_WORKFLOW.md` · `.agents/workflows/ci-triage/CI_FAILING_CHECK_TRIAGE_WORKFLOW.md` · `.agents/workflows/ecc-orchestration/ECC_ORCHESTRATION_WORKFLOW.md` · `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md` · `.agents/docs/orchestration-visual.md`
