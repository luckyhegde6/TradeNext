# Secrets & PII Rules (All Agents)

Applies to every agent, subagent, command, MCP call, and report in TradeNext. Companion to `.agents/security-checklist.md` and `.agents/rules/checklist.md`.

## Never

- Never read, print, write, or "just check" `.env*` files (`.env`, `.env.local`, `.env.production`, …). Only `.env.example` may be read, and only when needed.
- Never echo tokens, passwords, API keys, cookies, session secrets, private keys, or database connection strings (`DATABASE_URL`, `DIRECT_URL`, `ACCELERATE_URL`, …) in output, logs, docs, memory, commits, or PR bodies.
- Never put secrets or PII in prompts, subagent tasks, or subagent reports.
- Never expose secrets to the client: no `NEXT_PUBLIC_*` secret values.
- Never use production credentials for local, dev, or test work.
- Never copy a secret to "inspect" it. If a secret appears in output or a file, **stop and redact** the value (e.g. `postgresql://***@host/db`), then report the location, not the value.

## Always

- Redact in logs, docs, memory, and commits: `[REDACTED]` or a scheme/host-only hint.
- Least privilege: use only the credentials and tools the task needs; no production access without explicit approval.
- No PII in examples or fixtures: use synthetic names, emails, phone numbers, and IDs (e.g. `user@example.com`).
- Verify no secrets in a diff before commit (`git diff`, secret scan); Netlify secret scanning must stay green.
- Keep secrets server-side; auth cookies httpOnly, secure, sameSite.

## If a secret leaks

1. Stop the action.
2. Redact it where it appeared (do not repeat the value).
3. Report file/line + kind of secret (no value) to the orchestrator or user.
4. Recommend rotation if it reached a commit, log, or external service.
