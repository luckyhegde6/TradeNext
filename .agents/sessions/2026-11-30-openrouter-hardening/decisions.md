# Decisions & Reasoning — 2026-11-30 OpenRouter integration hardening

Branch `fix/openrouter-integration-audit`, stacked on PR #172. User approved all four audit workstreams after a live docs/API audit.

## D1. Default model = `openrouter/free`
- *Context:* live `/api/v1/models` showed 6/9 configured `:free` IDs gone; old default 404 (ZDR).
- *User decision (explicit):* "keep default to openrouter/free and from config it will be set to whatever available".
- *Impact:* `DEFAULT_MODEL = "openrouter/free"`; builtins = free router + auto + gemma-31b; editable catalog = gemma-26b. Admin config/env selects the concrete model. Tests synced.

## D2. Screener tools fixed in place
- *Context:* prompt advertised `search_stocks` (not defined) and quote tool called nonexistent `/api/nse/stock?symbol=`.
- *Why:* smallest truthful fix; no new tool implementations.
- *Impact:* prompt trimmed; quote URL corrected; new contract test.

## D3. Audit via session key, no provider contract change
- *Context:* `directPrompt` returns strings to 5+ callers; changing it to an object would be a large refactor.
- *Why:* add optional `sessionId` to `AIConfig`, log real usage, and bridge it to `trackAiCall` via a bounded session-keyed map consumed once. Keeps API stable, supports concurrent agents.
- *Impact:* `usageCapture.ts`, `AiCallEntry` extra fields, memory/SQLite/Prisma persistence, session ids in four call sites.

## D4. Server tools opt-in, not enabled
- *Context:* 11 tools available; account has no credits and workspace enforces ZDR; Fusion/Advisor/Subagent and web tools bill; apply_patch needs Responses API.
- *Why:* enabling by default could cause unexpected cost or 403/404; beta APIs may change.
- *Impact:* env flags default off; excluded cost-heavy/Responses-only tools; documented in spec 45 and TODO. MITM risk: web tools send URLs/data to third-party engines — leave off until user opts in.

## D5. OpenRouter MCP global config
- *Context:* official guide prescribes `~/.config/opencode/opencode.json` with `mcp.openrouter` remote URL.
- *Why:* project config is repo-shared and should not carry an OAuth-managed MCP entry.
- *Impact:* added via `opencode mcp add openrouter --global --url https://mcp.openrouter.ai/mcp`; status `needs authentication`, user must sign in via `/mcps` (skill forbids shell-driven interactive auth).

## Transparency
No `.env` edits, no package installs, no DB/schema changes, no secrets printed. Temp live-smoke scripts deleted. Merge/deploy left to user.
