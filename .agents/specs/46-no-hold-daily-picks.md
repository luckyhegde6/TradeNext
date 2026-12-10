# Spec 46 — Daily Recommendations are always BUY/SELL (no HOLD)

Status: implemented on user request 2026-11-30.

## Why
Daily picks in prod showed `0 Buy / 100 Hold` despite a `completed / 100 AI-analyzed` run. Evidence: historic stock rows carry explicit `HOLD` verdicts from the AI path; `recommendation-agent` maps any non-BUY/SELL verdict (including an AI HOLD) to HOLD with `success:true`. User decision: Daily Recommendations must never show HOLD.

## Goals / non-goals
- Goal: every persisted daily pick is BUY or SELL with actionable target/stop; an AI HOLD (or invalid/missing verdict) is converted to the existing directional prediction target and labeled `Prediction Targets`.
- Goal: Today's Picks UI shows only BUY/SELL cards and no HOLD section/summary card.
- Non-goal: changing Swing (keeps LONG/SHORT/OBSERVE), History/Performance historical HOLD records, or the mirror→Prisma outbox lag (tracked separately).

## Approaches
1. Prompt-only ("ask AI for BUY/SELL") — insufficient: model can still emit HOLD/malformed values.
2. Convert at persistence point (chosen): prompt says BUY/SELL only AND `analyzeBatch` replaces any HOLD with `calculateFallbackRecommendation` + `analysisMode: Prediction Targets` + audit error string. All downstream consumers (run rows, trackers, Sheets, Telegram, UI) then see directional picks.
3. UI filter only — rejected: hides the problem, leaves HOLDs persisted and broadcast.

## Constraints
- Reuse `calculateFallbackRecommendation` and `ANALYSIS_MODE_PREDICTION`; no new dependency/schema.
- `directPrompt`/catalog/OpenRouter config untouched.
- Tests: agent conversion + UI no-HOLD rendering; tsc/Jest/lint/quickbuild green.
