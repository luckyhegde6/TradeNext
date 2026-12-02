# OpenRouter Integration Hardening Implementation Plan

> **For agentic workers:** execute task-by-task with TDD; each task ends with a green targeted test and a commit.

**Goal:** Fix dead models/tool-calling, add auditable OpenRouter usage + session correlation, and add opt-in safe server tools.

**Architecture:** Keep `directPrompt`'s string contract; extend `AIConfig` with optional feature flags and a session id; capture real API usage in a bounded in-process store keyed by session id; merge it into `AiCallEntry` in `trackAiCall`. Catalog constants and prompts are corrected in place. Server tools ride in the existing request body only when explicitly enabled.

**Tech Stack:** Next.js 16 / TypeScript strict, Zod, Jest 30, OpenRouter Chat Completions API.

**Spec:** `.agents/specs/45-openrouter-integration-hardening.md`

## Global Constraints
- No new dependencies, no `.env` edits, no DB schema change, no provider key rotation.
- `BUILTIN_MODEL_IDS` must equal `AI_FALLBACK_MODELS`.
- `directPrompt()` keeps returning `Promise<string>`.
- Server tools beta → default off except `session_id`/JSON-mode+healing.
- No secret values in logs, tests, or commits.

## Review Focus
- Dead model id → default request must not 404 (Task 1 test + live smoke).
- Phantom tool in prompt / nonexistent tool route → no hallucinated calls, real quote route (Task 2).
- Concurrent AI calls → usage capture keyed by session id must not leak between calls (Task 3).
- Missing usage/generation id → monitor entry contains real values when API returns them (Task 3).
- Zero credits + ZDR → server tools flag off by default; enabling web tools must not break plain calls (Task 4).

---

### Task 1: Refresh model catalog + fallback chain
**Files:** `lib/services/ai/config.ts`, `lib/services/ai/modelChain.ts`, `lib/__tests__/aiModelCatalog.test.ts`
- [ ] Write failing test: builtin IDs = `["openrouter/free","openrouter/auto","google/gemma-4-31b-it:free"]`; `DEFAULT_MODEL = "openrouter/free"` (admin config/env picks the concrete model); `AVAILABLE_MODELS` contains only `google/gemma-4-26b-a4b-it:free`.
- [ ] Run it → FAIL.
- [ ] Update constants; keep sync guard test green; update catalog size assertion to 1.
- [ ] Run targeted test + tsc → PASS. Commit `fix(ai): refresh OpenRouter model catalog`.

### Task 2: Fix screener tool calling
**Files:** `lib/services/ai/prompts.ts`, `lib/services/ai/screener-agent.ts`, new `lib/__tests__/screenerTools.test.ts`
- [ ] Write failing tests: system prompt does not contain `search_stocks`; quote tool URL is `/api/nse/stock/<encoded symbol>/quote`.
- [ ] Run → FAIL.
- [ ] Remove phantom tool line; change `fetchJSON` path; keep error handling.
- [ ] Run targeted test + tsc → PASS. Commit `fix(ai): correct screener tool prompt and quote route`.

### Task 3: Audit usage + session correlation
**Files:** `lib/services/ai/llm-provider.ts`, new `lib/services/ai/usageCapture.ts`, `lib/services/ai/ai-monitoring.ts`, targeted agent config call sites, `lib/__tests__/aiUsageCapture.test.ts`, `app/admin/utils/ai-monitoring/page.tsx`
- [ ] Write failing tests: `noteAiUsage/takeAiUsage` isolates sessions and bounds buffer; `trackAiCall` merges captured usage into entry; `directPrompt` request body includes `session_id` when config supplies it (mock fetch).
- [ ] Run → FAIL.
- [ ] Add `AIConfig.sessionId?`; send `session_id`; log `{msg:"OpenRouter usage", generationId, usage}`; call `noteAiUsage`. Add store with 256-entry cap. Merge in `trackAiCall` (delete after read). Set session ids in intelligence/recommendation/swing/screener configs and their `trackAiCall` entries. Pass `timeframe` to admin calls fetch.
- [ ] Run targeted + full Jest + tsc → PASS. Commit `feat(ai): audit real usage and correlate OpenRouter generations`.

### Task 4: Opt-in server tools + JSON mode
**Files:** `lib/services/ai/config.ts`, `lib/services/ai/llm-provider.ts`, `lib/__tests__/llmProviderFeatures.test.ts`
- [ ] Write failing tests: with flags set, request body contains `response_format:{type:"json_object"}`, `plugins:[{id:"response-healing"}]`, `tools` entries for enabled `openrouter:datetime`/`web_search`/`web_fetch`; with flags unset, none of these fields are present; `reasoning` only when configured.
- [ ] Run → FAIL.
- [ ] Add optional flags to `AIConfig` + request assembly; default off. Document env names in spec/README (no `.env` edit).
- [ ] Run targeted + tsc → PASS. Commit `feat(ai): add opt-in OpenRouter JSON healing and server tools`.

### Task 5: Docs + verification + PR
- [ ] Update TODO items to done; AGENTS version row + changelog + Primer/agent-memory/Lessons/handoffs/session folder.
- [ ] Run `npx tsc --noEmit`, `npm run test`, `npm run lint`, `npm run quickbuild`, `check-doc-sizes`.
- [ ] Live smoke (no secret printed): default model chat 200 or explicit 429 (not 404 dead-model), generation/usage log present.
- [ ] Commit docs, push, open PR (stacked base `fix/admin-ai-monitoring-defects`).
