# Decisions — 2026-11-30 no-HOLD daily picks

## D1. Reject the explanatory notice
- User: "I needed BUY/SELL not the one you mentioned; I don't need a HOLD in Daily recommendation."
- Action: closed PR #174 (superseded) and targeted the daily pipeline.

## D2. Convert HOLD at the persistence point
- Prompt-only would still let a model emit HOLD or malformed values; UI filtering would hide persisted HOLDs. Convert in `analyzeBatch` to `calculateFallbackRecommendation` (BUY/SELL) with `analysisMode="Prediction Targets"` + audit error string, so every downstream consumer sees actionable picks.

## D3. UI no longer offers HOLDs in Today's Picks
- Removed HOLD section and Hold summary card; History/Performance/Swing unchanged.

## D4. TDD + headed verification
- Agent conversion and no-HOLD rendering tests written first, watched fail, then implemented; headed Playwright with mocked BUY/SELL/HOLD payload showed 2 cards and 0 HOLD mentions.

No DB writes; no schema/env/packages; merge/deploy user-controlled.
