# Plan 48 — Plug-and-play AI provider

Spec: `.agents/specs/48-ai-provider-plug-and-play.md`.

1. **Resolver** (`lib/services/ai/config.ts`) → verify: `npx jest lib/__tests__/aiProviderEndpoint.test.ts`
2. **Fallback chain** (`modelChain.ts`) provider-scoped → verify: same suite + `modelChain.test.ts`
3. **LLM provider** (`llm-provider.ts`): resolved URL/key, OpenRouter-only fields → verify: `llmProviderQuota.test.ts`, `intelligenceFallback.test.ts`, `recommendation-agent.test.ts`, `swing-agent.test.ts`
4. **Connection test** (`connectionTestService.ts`) → verify: `aiConnectionTestService.test.ts`
5. **Admin AI page**: provider/base URL/masked key + free-text model → verify: `npx tsc --noEmit`, `adminAiConfigModelManagement.test.ts`
6. **Docs**: `AGENTS.md` row, `.agents/changelog/versions-v3.64.md`, `Lessons.md` if a pattern emerges
7. **Gates**: `npx tsc --noEmit` · `npm run test` · `npm run lint` · `npm run quickbuild`

Rollback: unset the new env vars (default OpenRouter path unchanged) or revert the commit.
