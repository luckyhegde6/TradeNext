# Spec 45 — OpenRouter integration hardening (model catalog, tools, audit, server tools)

Status: **Approved by user 2026-11-30** (selected all four audit workstreams). Stacked on `fix/admin-ai-monitoring-defects` (PR #172); base `main`.

## Why
Live audit against OpenRouter docs + `/api/v1` found: default/fallback model IDs are dead, the screener agent advertises a tool it doesn't have and calls a nonexistent API route, AI monitoring stores estimated tokens with no generation/usage trace, and none of the 11 available server tools or prompt-caching/reasoning features are used. Users see AI failures and admins cannot audit cost/cache.

## Goals
1. Model catalog + fallback chain reflect the live OpenRouter catalog; the default model responds.
2. Screener tool calling is truthful and functional.
3. Every AI call can be correlated to an OpenRouter generation with real usage (tokens, cached tokens, cost) in logs/monitoring; `session_id` enables sticky routing and OpenRouter Sessions grouping.
4. Explicit, flag-gated use of safe OpenRouter features: `response_format` + response-healing plugin, `openrouter:datetime`, `openrouter:web_search`/`web_fetch` (opt-in), prompt-caching `session_id`. Reasoning tokens optional/opt-in.

## Non-goals / anti-goals
- No `openrouter:fusion`, `openrouter:advisor`, `openrouter:subagent`, `openrouter:shell`, `openrouter:bash`, `openrouter:image_generation`, or `openrouter:apply_patch` — zero credits + ZDR guardrail make them expensive or unavailable, and apply_patch needs the Responses API (app uses Chat Completions).
- No changes to `.env` (flags read from env with safe defaults), no package installs, no DB schema migration (audit fields live in existing JSON metadata).
- No provider/credential rotation; no admin UI redesign beyond the existing monitoring page.

## Constraints
- Live account has **no credits**; workspace enforces **ZDR guardrail**. Only two free tool-capable models exist: `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`.
- `BUILTIN_MODEL_IDS` must equal `AI_FALLBACK_MODELS` (`aiModelCatalog.test.ts` sync guard).
- `directPrompt()` must keep returning a string (all 5+ call sites depend on it); new data travels via optional config fields + structured logs + a small usage store.
- Server tools are beta (API may change) → all new request fields are behind explicit config flags, default off except `session_id` and `response_format`/healing where safe.
- No new dependencies; TypeScript strict; tests in `lib/__tests__/`.

## Approaches considered
1. **Refresh + harden in place** (chosen): update catalog constants, fix prompt/route, add optional config fields for session/features, capture usage in a bounded global store keyed by session id, merge into `trackAiCall`. Smallest diff, no provider contract change.
2. **Migrate all AI calls to Responses API + Agent SDK**: would unlock all server tools and structured output natively, but touches every agent, risks regressions, and beta tool APIs + zero credits make it premature. Deferred.
3. **Enable everything unconditionally**: rejected — cost, ZDR, and beta instability.

## Design
- `config.ts`: `DEFAULT_MODEL = "openrouter/free"` (user decision — concrete model comes from admin config/env, so the default is the live free router), builtin 3 = `openrouter/free` + `openrouter/auto` + gemma-31b; editable catalog = gemma-26b only. `AIConfig` gains optional `sessionId?: string`, `reasoning?: {effort?: ...; max_tokens?: number; exclude?: boolean}`, `serverTools?: ("datetime"|"web_search"|"web_fetch")[]`, `jsonMode?: boolean`, `responseHealing?: boolean`.
- `modelChain.ts`: fallbacks = `openrouter/free`, `openrouter/auto`, gemma-31b (dedup keeps primary first).
- `llm-provider.ts`: send `session_id` (body) when provided; send `reasoning`, `tools` with `openrouter:*` entries, `response_format`, `plugins` only when flags set; log structured `generationId` + real `usage`; store usage in `usageCapture.ts` keyed by session id (bounded, consumed by `trackAiCall`).
- Env switches (read in `getDefaultConfig()`, no `.env` file edit): `AI_REASONING_EFFORT` (e.g. `low`), `AI_SERVER_TOOLS` (comma list of `datetime|web_search|web_fetch`), `AI_JSON_MODE=1`, `AI_RESPONSE_HEALING=1`. All default off/empty. Pair `AI_RESPONSE_HEALING` with `AI_JSON_MODE=1` (plugin activates with JSON output on non-streaming requests). Web tools are billable — do not enable while the account has no credits.
- `ai-monitoring.ts`: `AiCallEntry` gains optional `sessionId`, `generationId`, `inputTokens`, `outputTokens`, `cachedTokens`, `cost`, `serverToolUse`; `trackAiCall` merges captured usage before buffering/persisting.
- Callers: set `sessionId` on config for intelligence (`intel:<symbol>`), recommendation batches (`rec:<batchId>`), swing batches, screener agent; include same id in `trackAiCall`.
- Admin monitoring: pass selected `timeframe` to the `calls` fetch.
- `prompts.ts` + `screener-agent.ts`: remove `search_stocks` from system prompt, point quote tool to `/api/nse/stock/<symbol>/quote`.
- Spec/plan files + docs recorded; TODO items marked done as each task lands.

## Success criteria
- `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild` green.
- Targeted tests: model catalog sync, usage capture/merge, request body flags, screener tool prompt/route.
- Live smoke: default model no longer 404; generation id + usage present in structured logs; no secret printed.
