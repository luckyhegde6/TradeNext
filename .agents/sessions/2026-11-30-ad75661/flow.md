# Execution Flow — 2026-11-30 (AI analysis "Request failed (500)" bugfix)

## 1. Symptom
Company → AI analysis button shows **"Analysis unavailable"** and **"Request failed (500)"** for some symbols. Prod log window: `OpenRouter API error 429` (`gemma-4-31b-it:free`, `upstream_provider_shared_pool`) → `Intelligence parse failed, retrying with simplified prompt, symbol=HDFCBANK` → `OpenRouter API error 404` (`ZDR violation (guardrail)`) → 500. Other log lines (Prisma 120s timeouts, leader elections, NSE fetches) are concurrent background noise, not the 500 path.

## 2. Root-cause trace
`CompanyIntelligence.tsx:66` (`Request failed (${res.status})`) ← `app/api/company/[ticker]/intelligence/route.ts:54,139` (`failed` → 500) ← `lib/services/ai/intelligence.ts`:
- `directPrompt()` (`llm-provider.ts:147-164`) returns provider-error SENTINEL STRINGS on non-2xx; it never throws.
- old `intelligence.ts:143` accepted any non-empty string except `"AI is not configured…"` → 429/404 string became `aiResponse`, loop `break`ed → fallbacks skipped.
- old `intelligence.ts:159` parsed the sentinel → `parseStockAnalysisResponse` uses `extractJson` + `normalizeAnalysis` → null (truncated body) or a fabricated analysis (complete `{"error":…}`).
- old `intelligence.ts:166` simplified retry called `directPrompt(simplifiedPrompt)` with **no config** → global default model → second provider error → `status:"failed"` → 500.
- old `intelligence.ts:133` `modelFallbackChain()` had **no primary** (other agents pass `config?.model`).

## 3. Code changed this session
| File | Change | Why |
|------|--------|-----|
| `lib/services/ai/intelligence.ts` | Filter provider-error sentinels, include configured primary in chain, break only after a successful parse, simplified retry on same model, `sawQuotaExhausted` → honest status | Fix root cause: provider error never becomes analysis content |
| `lib/services/ai/intelligence-prompt.ts` | `parseAnalysisJson()` rejects non-object + `{"error":…}` envelopes | Defense against fabricated verdicts |
| `lib/__tests__/intelligenceFallback.test.ts` | NEW 6 regression tests using exact prod error shapes | Prove red → green |
| `.agents/workflows/bugfix/BUGFIX_WORKFLOW.md` | NEW reusable bugfix workflow | User request |
| Docs (AGENTS, CHANGELOG, Primer, agent-memory, Lessons, HANDOFF, latest, session-todos, this session) | v3.61.5 entry + RCA/evidence | Mandatory documentation rule |

## 4. Verified so far (fresh evidence)
- RED: new suite before fix — 5 failed / 1 passed (wrong modelUsed, false `generated`, wrong status).
- GREEN after fix: `npx jest lib/__tests__/intelligenceFallback.test.ts lib/__tests__/intelligence.test.ts lib/__tests__/stock-analysis-prompt.test.ts lib/__tests__/llmProviderQuota.test.ts` → **4 suites / 42 tests passed**.
- `npx tsc --noEmit` clean.
- `npm run test` → **128 suites / 1971 passed / 4 skipped / 0 failed** (pre-existing log noise from dev-check fixture scripts; no test failures).
- `npm run lint` → **0 errors / 89 warnings**, exit 0.
- `npm run quickbuild` → **198/198**, exit 0.
- `node scripts/dev-checks/check-doc-sizes.mjs` → OK.
- Live `directPrompt` smoke with local OpenRouter key: `google/gemma-4-31b-it:free` → HTTP 429 upstream (isQuotaExhausted=false, startsWith "AI request failed"=true, parse→null); `nvidia/nemotron-3-ultra-550b-a55b:free` → 404 ZDR; `openrouter/free` → 429 upstream; `openrouter/auto` → 402 credits. Local workspace currently has no working free route, so live end-to-end `generated` is not possible here; regression suite covers the failover contract.

## 5. Verification matrix
| Check | Command | Pass criterion |
|-------|---------|----------------|
| Regression RED/GREEN | `npx jest lib/__tests__/intelligenceFallback.test.ts …` | fails before fix, passes after |
| Types | `npx tsc --noEmit` | zero errors |
| Unit suite | `npm run test` | 0 failed |
| Lint | `npm run lint` | 0 errors |
| Production build | `npm run quickbuild` | exit 0, 198/198 |
| Docs budget | `node scripts/dev-checks/check-doc-sizes.mjs` | OK |
| Secrets/hygiene | `git status` + diff review | no `.env*`, no secrets, no junk |

## 6. Execution order (replay)
1. `git checkout -b fix/ai-analysis-fallback-500` from clean `main@ad75661`.
2. Grep UI string → route → orchestrator → provider; read logs line by line.
3. Write failing `intelligenceFallback.test.ts`; run it (RED).
4. Edit `intelligence.ts` + `intelligence-prompt.ts`; rerun targeted tests (GREEN).
5. Run tsc / full Jest / lint / quickbuild / doc-size.
6. Live OpenRouter sentinel smoke; delete temp scripts.
7. Write session log + workflow folder + repo docs.
8. `git diff --check` → commit → push → PR (merge/deploy remain user-controlled).
