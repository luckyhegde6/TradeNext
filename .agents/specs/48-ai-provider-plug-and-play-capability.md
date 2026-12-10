# Capability Plan 48 — Plug-and-play AI provider

Status: **approved** (user, 2026-12-08). Owner: AI platform.

## Problem

The AI layer is hardwired to OpenRouter (`https://openrouter.ai/api/v1` in `lib/services/ai/llm-provider.ts` and `connectionTestService.ts`; key from `OPENROUTERKEY`/`OPENROUTER_API_KEY`; model from `AI_MODEL`). The account has no credits, and OpenRouter's free pool is routinely upstream-rate-limited (HTTP 429 from Google AI Studio's shared pool), which degrades every AI feature to technical predictions. Users with a key for another OpenAI-compatible provider cannot use it without code edits.

## Desired outcome

Select the AI backend with environment variables only; the default stays OpenRouter so existing deployments are unchanged. Supported presets: `openrouter`, `gemini`, `groq`, `cerebras`, `mistral`, `together`, `huggingface`, `ollama`, `custom`.

## Constraints and invariants

- Default (`AI_PROVIDER` unset) behaves byte-identically to today: OpenRouter URL, existing key vars, existing model default.
- No schema change; env-only.
- OpenRouter-specific request fields (`session_id`, `plugins.response-healing`, `openrouter:*` server tools, `reasoning.effort`) are sent **only** for `openrouter`; other OpenAI-compatible endpoints must not receive unknown fields.
- The fallback model chain must never request an OpenRouter-only model id from another provider.
- `directPrompt` keeps its never-throw string contract and the `"AI request failed (HTTP <status>)"` marker (quota detection keys off it).
- No secrets are logged; keys are masked in the admin UI.
- Provider failures degrade to technical predictions (existing behavior).

## Interfaces

- `lib/services/ai/config.ts`: `resolveAiEndpoint(): { provider, baseUrl, apiKey }` (pure-ish, reads env; trims; strips trailing `/`; validates the URL; never throws).
- `lib/services/ai/modelChain.ts`: fallback chain scoped to the active provider.
- Admin AI config page shows provider, base URL and masked key.

## Out of scope

- Provider-specific SDKs, streaming, tool-calling parity, model catalogs per provider, automatic provider switching.
- Setting Netlify env values (user action).

## Open questions

None blocking. Model ids are provider-specific and remain the operator's responsibility via `AI_MODEL`.
