# Investigation — Decision engine tuning admin page (2026-12-11)

## What actually exists

**Two separate "decision engine" layers:**

1. `lib/services/decision/` — purely deterministic `analyzeStock(symbol): DecisionConclusion`. Fixed thresholds. **Zero callers** in `app/` or `lib/`. Specs: `16-decision-engine`, `17-decision-engine-monitoring`, `18-laya-real-inference`, `47-decision-engine-current-math`. Old Spec 17 `GET/DELETE /api/admin/decision/monitoring` was removed (404s); `app/admin/utils/ai-monitoring` confirms. No admin `app/admin/decision`.
2. **Production daily + swing prediction path** (what users see):
   - `lib/services/dailyRecommendationService.ts` + `lib/services/ai/recommendation-agent.ts`
   - `lib/services/ai/swing-agent.ts`
   - `lib/services/ai/fallbackAnalysis.ts`
   - `lib/services/recommendationLevelEvaluator.ts`

## Tunables inventory (all currently hardcoded constants; no runtime persistence)

**Shared `fallbackAnalysis` + `volatilityLevels`:** `FALLBACK_MIN_CONFIDENCE=40`, `FALLBACK_MAX_CONFIDENCE=65`, `vol = clamp(volatility20 ?? 5, 2, 25)`, `targetPct = clamp(vol * 0.015, 0.05, 0.15)`, `stopPct = clamp(vol * 0.01, 0.03, 0.08)`.

**Daily `inferDailyDirection` + `calculateFallbackRecommendation`:** `score = changePercent + momentum20 * 0.25`; BUY if `score >= 0` else SELL; confidence `clamp(min + min(abs(score)*2 + bonus(5), 25), 40, 65)`; `timeHorizon short if abs(changePercent) > 3 else medium`. HOLD never returned (Spec 46); AI HOLD converted to `calculateFallbackRecommendation`. 

**Swing `inferSwingDirection` + `calculateFallbackSwingAnalysis`:** `changePercent > 1.5 && momentum20 > 5 → LONG`; `changePercent < -1.5 && momentum20 < -5 → SHORT`; else OBSERVE; confidence components `min(momentum20,25)`, `min(abs(momentum20),25)`, `min(abs(changePercent)*2 + abs(momentum20)*0.5, 12)`; `distanceFrom20dHigh > 10 → -10`; clamp 40–65; `timeHorizon short if abs(changePercent)>3`, `long if distanceFrom20dHigh > 5`, else medium.

**`recommendationLevelEvaluator`:** `DIRECTION_DEFAULTS` BUY/SELL `targetPct=0.1`, `stopLossPct=0.05`, HOLD `0.05/0.05`; `MAX_LEVEL_MULTIPLIER=3`, `MIN_LEVEL_MULTIPLIER=0.3`; direction invariants; `evaluateRecommendationLevels`.

**`recommendation-agent` (daily AI):** `SYSTEM_PROMPT`; `BATCH_SIZE=20`, `CONCURRENCY=3`, `RETRY_MAX=2`, `RETRY_BASE_DELAY_MS=1500`, `MAX_RETRY_DELAY_MS=8000`, `BATCH_TIMEOUT_MS=300000`, `FALLBACK`, `rankStockAnalysisResults`; `evaluateRecommendationLevels`. `HOLD` → prediction. `normalizeRecommendation`. `confidence 0-100`. `timeHorizon`. 

**`swing-agent`:** `SYSTEM_PROMPT_SWING`, `BATCH_SIZE=5`, `CONCURRENCY=3`, retry, `clampEntry` LONG `[0.95p,1.02p]`, SHORT `[0.98p,1.05p]`, `evaluateRecommendationLevels`, `LONG/SHORT/OBSERVE`, `confidence`,`momentumScore`, `target/stop`, `timeHorizon`. 

**AI provider config** `app/admin/ai` + `/api/admin/ai/config` + `lib/services/ai/config.ts`; persisted in `Secret.name='ai_config'`. `model`, `temperature`, `maxTokens`, `enabled`, provider `AI_PROVIDER`, base URL, key (masked), `modelFallbackChain`. Persistence vehicle `Secret.metadata` KV; **no schema change required** for runtime params. 

**`lib/services/decision` params (if this is actually the target engine!):** `fuseVerdict` BUY `mean>=0.6`, SELL `mean<=-0.4`, HOLD; `IB=1 if any fundamentals`, `PM=-1/0/1` by `maxDrawdownPct 20%/10%/0`, `SWING -0.8/0.5/0.8/-0.8`, `RSI14`, `SMA20/SMA50`, `±1%`, `HIST_DAYS=200`, `positionSizePct` base `1`, `ATR14`. 

## Performance data

- `RecommendationTracker` per-pick: `entryPrice`,`currentPrice`,`targetPrice`,`stopLoss`,`timeHorizon`,`confidence`,`aiRecommendation`,`analysisMode`,`reasoning`,`riskFactors`,`screenerAttribution`, `status`, `lastCheckedAt`, `createdAt`. 
- `RecommendationStatusHistory`. `RecommendationArchive`. `DailyRecommendationStock`. `RecommendationPerformance`. 
- `checkRecommendationPerformance` returns `checked`, `targetAchieved`, `stopLossHit`, `archived`. 
- `SwingSignal` per-pick incl. `analysis`,`indicators`,`momentumScore`,`families`,`screenerNames`,`confidence`,`targetPrice`,`stopLoss`,`currentPrice`,`returnPercent`,`status`,`analysisMode`. `checkSwingPerformance`. 
- `getPerformanceList`, `PerformanceTab`. 
- `prediction-tracker`, `performance-monitor`, `prompt-manager`, `self-learning` — **in-memory, NOT wired** to daily/swing; `prompt-manager` adjusts *prompt* versions not numeric params; agent types recommendation/screener/alert. 
- `AI monitoring` tracks calls/tokens/latency/success/errors/prompts/model — **not prediction accuracy**. 
- **No aggregate accuracy / hit rate / return attribution per parameter version; no parameter-version linkage on each pick; no backtest/simulation of parameter change.** 

## Admin + conventions

- `app/admin` + `app/admin/layout`; admin API `auth()` + `role==='admin'`; `export const runtime="nodejs"`; Zod validation; logger. 
- Charting available: `recharts`, `chart.js`, existing `PnLChart`, `RiskMetricsCards`. 
- Spec numbering: 47 `decision-engine-current-math`, 48 `ai-provider-plug-and-play`, 49 `google-sheets-reconciliation`; next NN **50**; spec template `.agents/templates/spec-template.md`; plan `writing-plans`. Spec-driven gate + human approval mandatory. No schema/package/env/prod without permission.

## Constraints

No invented product truth; OPEN QUESTIONS block; smallest complete change; no tested claims; no secrets/PII; no auto git. 
