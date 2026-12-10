# Decision Engine Current Math Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish test-proven correctness for the existing deterministic `lib/services/decision` `analyzeStock()` path without changing providers, outputs outside pure math, schema, routes, packages, or production.

**Architecture:** Keep pure functions in `technical.ts`, `portfolio.ts`, `fundamental.ts`, `engine.ts`. `analyzeStock()` remains server-side and no-provider; optional full OHLCV bars improve ATR without breaking close-only callers. No inert/provider flag is added because no provider exists.

**Tech Stack:** TypeScript, Next.js, Jest, existing NSE `fetchSecurityWiseHistoricalData` / `securityWiseBarsToOHLCV`, existing fundamental services. No new packages.

**Spec:** `.agents/specs/47-decision-engine-current-math.md`

## Global Constraints

- No provider, no Laya, no `@typesafe-ai/sdk`, no `onnxruntime-node`, no `@huggingface/tokenizers`.
- No `DECISION_PROVIDER`, `DECISION_POC_ENABLED`, `DECISION_LAYA_REAL`, `.env`, `.env.*`, schema, migration, API, Swagger, Prisma, package, production, or UI changes.
- Existing `DecisionConclusion`, `Verdict`, `fuseVerdict`, `analyzeStock`, pure indicator exports stay compatible.
- Close-only `runTechnicalAnalysis(closes)` callers must remain valid.
- `HOLD` when no perspectives are present remains.
- No daily/swing/intelligence wiring in this slice.
- No new dependencies, no secrets, no generated junk.

## Review Focus

- Empty, one-bar, flat, non-positive, no-loss, and high-volatility series must not produce `NaN`, `Infinity`, or negative drawdown.
- `ema` must seed with SMA and not apply seed twice; insufficient history returns `null`.
- `runTechnicalAnalysis` close-only callers keep `atr: null`; full OHLCV callers get real ATR.
- `analyzeStock` must preserve `DecisionConclusion` and pass full NSE bars.
- `marginTrend` must not claim margins are computed without evidence; absent/failed fundamentals stay absent.
- `fuseVerdict` existing `HOLD` semantics stay unchanged.

---

### Task 1: `riskStats` numerical safety

**Files:**
- Modify: `lib/services/decision/portfolio.ts`
- Test: `lib/__tests__/decisionEngine.test.ts`

**Interfaces:**
- Consumes: `closes: number[]`
- Produces: unchanged `RiskStats { volatilityStd, maxDrawdownPct, sharpeRatio }`

- [x] **Step 1: Write failing tests** for empty, one-bar, flat, non-positive, no-loss, and finite outputs.
- [x] **Step 2: Run `npx jest lib/__tests__/decisionEngine.test.ts --runInBand` and confirm RED for `NaN`.**
- [x] **Step 3: Fix `riskStats` minimally; clamp drawdown to `>=0`; sample variance denominator `n-1` only when `n>1`.**
- [x] **Step 4: Run targeted test GREEN.**

### Task 2: `ema` correctness

**Files:**
- Modify: `lib/services/decision/technical.ts`
- Test: `lib/__tests__/decisionEngine.test.ts`

**Interfaces:**
- Consumes: `closes: number[]`, `period: number`
- Produces: unchanged `number | null`

- [x] **Step 1: Write failing hand-computed `ema` test.**
- [x] **Step 2: Confirm RED.**
- [x] **Step 3: Seed with SMA of first `period`, iterate `closes.slice(period)`, `k=2/(period+1)`.**
- [x] **Step 4: Run targeted test GREEN.**

### Task 3: optional full OHLCV for ATR

**Files:**
- Modify: `lib/services/decision/technical.ts`, `lib/services/decision/engine.ts`
- Test: `lib/__tests__/decisionEngine.test.ts`

**Interfaces:**
- Consumes: existing `runTechnicalAnalysis(closes: number[])` or `(closes, bars?: OHLCV[])`
- Produces: unchanged `SwingTechnicals`; `atr` number when full bars available, `null` close-only
- `analyzeStock` keeps `DecisionConclusion` and passes `bars`.

- [x] **Step 1: Write failing close-only compatibility + full-bars ATR tests.**
- [x] **Step 2: Confirm RED.**
- [x] **Step 3: Add optional `bars`, use `atr(...)`, pass `bars` in `analyzeStock`.**
- [x] **Step 4: Run targeted test GREEN.**

### Task 4: honest fundamental `marginTrend`

**Files:**
- Modify: `lib/services/decision/fundamental.ts`
- Test: `lib/__tests__/decisionEngine.test.ts`

**Interfaces:**
- Consumes: `getFinancialScore(symbol)`
- Produces: unchanged `IBFundamentals`; omit `marginTrend` unless evidence exists

- [x] **Step 1: Write failing test: successful object without margin evidence does not set `marginTrend`.**
- [x] **Step 2: Confirm RED.**
- [x] **Step 3: Remove `marginTrend` inference from object keys; never invent margin evidence.**
- [x] **Step 4: Run targeted test GREEN.**

### Task 5: docs + verification

**Files:**
- Modify: `.agents/session-todos.md`
- No production code changes.

- [x] **Step 1: Update current Decision Engine todos; mark Spec 16/17/18 stale for current slice; no provider/Laya.**
- [x] **Step 2: `npx tsc --noEmit`.**
- [x] **Step 3: `npm run test` RUN ALONE.**
- [x] **Step 4: `npm run lint`.**
- [x] **Step 5: `npm run quickbuild`.**
- [x] **Step 6: `git diff --check`; no junk; no secrets.**

### Ruling ledger

- Ruling: current math engine chosen over stale Spec 16/17/18 — no provider/Laya because current repo has neither — cost: no system-one/provider features in this slice.
- Ruling: no daily/swing/intelligence wiring in first slice — avoids unreviewed output-contract changes — cost: wiring remains follow-up.
- Ruling: no inert/provider flag — no provider exists and no-provider math must not silently disable `analyzeStock` — cost: future provider needs new spec.
