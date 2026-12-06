# v3.63.0 — OpenRouter integration hardening (spec/plan 45)

Branch `fix/openrouter-integration-audit`, stacked on PR #172. User approved all four audit workstreams after a live docs/API audit. Spec `.agents/specs/45-openrouter-integration-hardening.md`, plan `.agents/plans/45-openrouter-integration-hardening.md`. No schema/migration/env/package change; no merge/deploy.

## Root causes / changes
1. **Dead model catalog:** 6 of 9 configured `:free` IDs no longer in live `/api/v1/models`; the old default returned HTTP 404 (ZDR guardrail). Per user decision `DEFAULT_MODEL = "openrouter/free"` — the concrete model comes from admin config/env. Builtins `openrouter/free`, `openrouter/auto`, `google/gemma-4-31b-it:free`; editable catalog `google/gemma-4-26b-a4b-it:free`; `modelChain.ts` + admin/catalog tests synced.
2. **Screener tool contract:** prompt advertised nonexistent `search_stocks`; `get_stock_quote` hit nonexistent `/api/nse/stock?symbol=`. Prompt trimmed; route changed to `/api/nse/stock/[symbol]/quote`; new `screenerTools.test.ts`.
3. **No session/usage audit:** `directPrompt` discarded `data.id`/`data.usage`; monitoring stored caller estimates. Added `AIConfig.sessionId` → top-level `session_id` (sticky routing + OpenRouter Sessions), structured usage logging, bounded session-keyed `usageCapture.ts`, and `trackAiCall` merge (real tokens/cost/cache/server tools into memory + SQLite/Prisma metadata). Session ids set for intelligence, recommendation/swing batches, screener. Admin calls fetch now honours the selected timeframe.
4. **Opt-in OpenRouter features:** `AI_REASONING_EFFORT`, `AI_SERVER_TOOLS` (datetime/web_search/web_fetch), `AI_JSON_MODE`, `AI_RESPONSE_HEALING` read in `getDefaultConfig()`; request body includes them only when set. Fusion/Advisor/Subagent/Shell/Bash/Image/Apply-Patch deliberately excluded (cost, ZDR, Responses-API-only). Web tools bill per call — leave off while account has no credits.
5. **OpenCode MCP:** added globally via `opencode mcp add openrouter --global --url https://mcp.openrouter.ai/mcp` (official OpenRouter guide). Status `needs authentication` — user must use `/mcps` → openrouter → Authenticate.

## Verified
- TDD red→green for all four tasks; new tests: `aiModelCatalog`, `screenerTools`, `aiUsageCapture`, `llmProviderSession`, `llmProviderFeatures`.
- `npx tsc --noEmit` clean · `npm run test` **131 suites / 1978 passed / 4 skipped / 0 failed** · `npm run lint` **0 errors / 89 warnings** · `npm run quickbuild` **198/198** · pre-commit gates green on each commit.
- Live smoke: default `openrouter/free` no longer 404s (currently 429 upstream because both free gemma endpoints are rate-limited); no secret printed. Live API probes: 11 server tools available, account has no credits, 6 stale catalog IDs absent.

## Not done
OpenRouter MCP OAuth sign-in (user action in `/mcps`); no credits → `openrouter/auto` 402 and web tools should stay off; production deploy/merge user-controlled. Lesson 180.

---

# v3.63.1 — ECC contribution-review wiring (docs/skills only; not tested)

Branch `feature/prisma-8-upgrade`. No code/app change; no `.opencode/skills`; no nested subagents; no `experimental.subagent_depth`; no package/schema/env/prod change; no auto `gh`; no commit/push. **Not tested.**

## Wired (all on `gh-helper`, canonical `.agents/skills`)
1. `ecc-contribution-review` — prepare an ECC skill contribution for maintainer review; observations + evidence; `require_review`, not approval; compiler does not verify claims. Path `.agents/skills/ecc-contribution-review/`.
2. `skill-host-compat` — host-compat gate for Codex/Cursor skill copies (no Claude-only substitutions in executable bash/sh/zsh fences; Codex copy keys `name`/`description`/`metadata`/`license`/`allowed-tools`; no `origin`/`version`/`argument-hint`; `.agents/skills`). Run before skill PR. Path `.agents/skills/skill-host-compat/`.
3. `writing-skills` — skill authoring TDD (RED/GREEN/REFACTOR; `Use when…` description, third person; name/description rules; no nested `subagent`). Provided by superpowers runtime `writing-skills`; no canonical `.agents/skills` duplicate; no `.opencode/skills`.
4. `ecc-conventions` — TradeNext conventions, validation/security/error handling, no auto git/sensitive ops, no `experimental.subagent_depth`. Path `.agents/skills/ecc-conventions/SKILL.md`. Already wired; re-listed.
5. `gh-helper` — this agent (GitHub/Git diff review + verification; requested only; no auto `gh` push/merge/PR; no merge; no auto git; no `.env*`; no package/schema/env/prod; no nested). Profile `.agents/agents/gh-helper.md` + `.opencode/opencode.json` `agent.gh-helper`. Already wired; skills added.
6. `cloudflare-security-audit` — pre-commit/pre-PR static security audit (XSS, serverless, secrets, AI calls; block HIGH/MEDIUM unfixed). Path `.agents/skills/cloudflare-security-audit/`. Already in matrix; now wired on `gh-helper`.
7. `verification-loop` — verification report (build/types/lint/tests/security/diff; target acceptance; no claim without run + observed). Path `.agents/skills/verification-loop/`.

## Files changed
- `.agents/agents/gh-helper.md` — appended `## Skills & Tools` wiring list (pre-existing sections untouched).
- `.opencode/opencode.json` — `agent.gh-helper.prompt` rewritten to wire the seven + constraints (`no .opencode/skills`, `no experimental.subagent_depth`, `no nested subagent`, `no auto gh`, `no .env*`, `no package/schema/env/prod`, `no production`, permissions `ask`); permissions unchanged.
- `.agents/AGENT-SKILL-MATRIX.md` — `gh-helper` related skills + skill-inventory rows.
- `AGENTS.md` — v3.63.1 version row + Focused skills rows.
- `.agents/CHANGELOG.md` + `.agents/changelog/versions-v3.63.md` — this entry.
- `TODO.md`, `Primer.md`, `agent-memory.md`, `Lessons.md`, `.agents/session-todos.md` — bookkeeping.

## Not done
No new skill created; no `.opencode/skills`; no nested subagent; no `experimental.subagent_depth`; no package/schema/env/prod; no auto `gh`; no API/OpenAPI change; no testing (not tested); no commit/push/PR/merge.
