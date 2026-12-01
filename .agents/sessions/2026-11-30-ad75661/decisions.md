# Decisions & Reasoning — 2026-11-30 (AI analysis "Request failed (500)" bugfix)

Branch `fix/ai-analysis-fallback-500` from `main@ad75661`. User request: investigate a few failing AI analyses, find RCA, fix, verify locally, document, commit, raise PR, and record the bugfix workflow in a new folder.

## D1. Branch from clean `main` before touching code
- *Context:* `git status` clean, current branch `main` at `ad75661`.
- *Why:* isolating a bugfix from unrelated work; no stash/carry-over risk.
- *Impact:* created `fix/ai-analysis-fallback-500`; no schema/env/package change.

## D2. Root-cause attribution (systematic-debugging Phase 1–3)
- *Context:* prod UI showed "Analysis unavailable / Request failed (500)"; logs showed `OpenRouter API error status=429` (`gemma-4-31b-it:free`, `limit_source=upstream_provider_shared_pool`) → `Intelligence parse failed, retrying with simplified prompt` → `OpenRouter API error status=404` (`ZDR violation (guardrail)`) → 500.
- *Why:* traced UI → `CompanyIntelligence.tsx` (500 branch) → `GET/POST /api/company/[ticker]/intelligence` (`failed` → 500) → `getInvestmentIntelligence()` in `lib/services/ai/intelligence.ts`. `directPrompt()` in `llm-provider.ts` NEVER throws — on HTTP 429/404 it RETURNS `"AI request failed (HTTP xxx)… [<provider JSON>]"`. The orchestrator's only rejection filter was `response.startsWith("AI is not configured")`, so a provider-error string was accepted as AI content, the fallback loop `break`ed on it, parse failed, and the simplified retry called `directPrompt(simplifiedPrompt)` with NO config → global default model → another provider error → `status:"failed"` → 500. `modelFallbackChain()` was also called with NO primary (unlike the other 3 agents), and `parseStockAnalysisResponse()` accepts ANY JSON object (including `{"error":…}`) via `normalizeAnalysis` default-filling — a fabricated-analysis risk.
- *Impact:* fix in `intelligence.ts` (provider-error filter, parse-before-break, primary included in chain, simplified retry on the answering model, honest quota vs failed status) + defensive `parseStockAnalysisResponse` guard.

## D3. Tests first (TDD), mock only unavoidable boundaries
- *Context:* provider is external; reproduced with real provider-error string shapes copied from the incident logs.
- *Why:* watch the regression fail before implementing (RED), then make it pass (GREEN). Live OpenRouter smoke used to verify the sentinel shapes and `isQuotaExhausted` behavior, not as the regression gate.
- *Impact:* new `lib/__tests__/intelligenceFallback.test.ts` (6 tests); existing `intelligence.test.ts` + `stock-analysis-prompt.test.ts` + `llmProviderQuota.test.ts` kept unchanged and green.

## D4. Honest final status when no model works
- *Context:* old code returned `quota_exhausted` (503) for ALL no-response cases, even transient provider 429/404.
- *Why:* account-wide quota (`free-models-per-day` / 402 credits) must stay distinct from a provider-specific error; otherwise UI blames credits for an upstream rate-limit.
- *Impact:* `sawQuotaExhausted` flag → `quota_exhausted` only for account-wide signals, `failed` otherwise; audit metadata records which.

## D5. Workflow folder added (user request)
- *Context:* user asked to document this bugfix workflow for future bugs/issues.
- *Why:* one reusable checklist with RCA → repro → TDD → verify → docs → commit/PR, linked from the session log; no new tooling or dependency.
- *Impact:* `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md`.

## Transparency
- No prod DB/env/deploy changes; no package installs; no merge. Temporary live-smoke scripts were deleted before commit. OpenRouter key was read from local `.env` only for the smoke call; no secret value printed or staged.
