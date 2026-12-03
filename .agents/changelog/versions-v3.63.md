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
