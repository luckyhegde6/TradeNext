# Spec 47 — Decision Engine current math path

**Status:** approved by user choice “Current math engine (Recommended)” on 2026-12-02.
**Source:** existing `lib/services/decision/`, not stale Spec 16/17/18 provider-agnostic Laya/system-one plans.

## Goal
Finish the existing deterministic `analyzeStock(symbol): Promise<DecisionConclusion>` path without adding providers, packages, schema, routes, or production changes.

## Scope IN
- Preserve existing `DecisionConclusion`, `Verdict`, `fuseVerdict`, `analyzeStock`, pure indicator exports.
- No provider, no Laya, no `@typesafe-ai/sdk`, no `onnxruntime-node`, no `@huggingface/tokenizers`.
- No `DECISION_PROVIDER`, no `DECISION_POC_ENABLED`, no `DECISION_LAYA_REAL`.
- No daily/swing/intelligence behavior changes in this slice; wiring is a separate follow-up requiring explicit output-contract review.
- No Prisma/schema/env/production changes.
- Fix only test-proven correctness issues in existing pure math:
  - `riskStats` must not return `NaN`, must handle empty, one-bar, flat, non-positive, and no-loss series safely.
  - `ema` must seed with SMA then iterate only subsequent closes.
  - `runTechnicalAnalysis` may accept optional full `OHLCV` bars to compute ATR while preserving existing close-only callers.
  - `analyzeStock` passes real high/low bars into technical analysis.
  - fundamental `marginTrend` must not claim margins are computed just because `getFinancialScore` returned an object with keys.
- Existing `HOLD` default when no perspectives are present remains.

## Scope OUT
- Provider-agnostic choice/score/noul system-one engine.
- Admin decision routes, monitoring tab, OpenAPI changes.
- Screener POC A, swing autoseed POC B.
- Real Laya inference / weights / ONNX.
- Daily recommendation / swing / intelligence output changes.
- GitHub wiki, production deploy, package installs, migrations.

## Verification
- TDD RED→GREEN for each behavior.
- `npx tsc --noEmit`.
- `npm run test` run alone.
- `npm run lint`.
- `npm run quickbuild`.
- No new junk artifacts or secrets.
