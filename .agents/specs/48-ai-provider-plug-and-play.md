# Spec 48 — Plug-and-play AI provider (`AI_BASE_URL` + `AI_API_KEY`)

Status: approved capability plan 48. References: `.agents/specs/48-ai-provider-plug-and-play-capability.md`.

## 1. Configuration

| Env | Meaning | Default |
| --- | --- | --- |
| `AI_PROVIDER` | preset: `openrouter` `gemini` `groq` `cerebras` `mistral` `together` `huggingface` `ollama` `custom` | `openrouter` |
| `AI_BASE_URL` | explicit endpoint, wins over the preset | preset URL |
| `AI_API_KEY` | explicit key | `OPENROUTERKEY` → `OPENROUTER_API_KEY` → `""` |
| `AI_MODEL` | provider model id | existing default |

Preset endpoints:
- openrouter: `https://openrouter.ai/api/v1`
- gemini: `https://generativelanguage.googleapis.com/v1beta/openai/`
- groq: `https://api.groq.com/openai/v1`
- cerebras: `https://api.cerebras.ai/v1`
- mistral: `https://api.mistral.ai/v1`
- together: `https://api.together.xyz/v1`
- huggingface: `https://router.huggingface.co/v1`
- ollama: `http://localhost:11434/v1` (empty key allowed)
- custom: no default → `AI_BASE_URL` required

Unknown `AI_PROVIDER` falls back to `openrouter` (logged once, never throws).

## 2. Functions

`lib/services/ai/config.ts`:
```ts
export type AiProvider = "openrouter" | "gemini" | ... | "custom";
export const AI_PROVIDER_PRESETS: Record<...>;
export function resolveAiProvider(): AiProvider;
export function resolveAiBaseUrl(): string;
export function resolveAiApiKey(): string;
export function resolveAiEndpoint(): { provider: AiProvider; baseUrl: string; apiKey: string };
```
Rules: trim; strip trailing `/`; if `AI_BASE_URL` is not an absolute http(s) URL, log a warning and use the preset; never throw.

`lib/services/ai/llm-provider.ts`:
- `directPrompt` uses `resolveAiBaseUrl()`/`resolveAiApiKey()`.
- OpenRouter-only body fields only when `provider === "openrouter"`.
- Non-OK response keeps `AI request failed (HTTP <status>).` + trimmed provider detail.

`lib/services/ai/modelChain.ts`:
- `modelFallbackChain(primary?, provider?)`: OpenRouter keeps today's list; any other provider returns `[primary]` (or `AI_FALLBACK_MODELS` CSV when set).

`connectionTestService.ts`: same endpoint resolution.

## 3. Admin UI

`/admin/ai` shows the active provider, base URL and a masked key (never the value). OpenRouter catalog only for `openrouter`; free-text model otherwise.

## 4. Acceptance criteria

- [ ] With no new env vars, the URL/key/model are exactly today's.
- [ ] `AI_PROVIDER=gemini` + `AI_API_KEY=…` + `AI_MODEL=gemini-2.0-flash` sends requests to Google's OpenAI-compatible endpoint.
- [ ] `AI_BASE_URL` overrides the preset; a trailing slash is normalized.
- [ ] OpenRouter-only fields are absent for non-OpenRouter providers.
- [ ] Fallback chain contains no OpenRouter ids for non-OpenRouter providers.
- [ ] Resolver never throws on garbage env.
- [ ] Unit tests cover the above; existing AI suites stay green.

## 5. Security

No key logging; masked display; provider body detail is trimmed like today; no dependency added.
