# Security Command

> Run a comprehensive security review. Findings are blockers until fixed or explicitly accepted.

## Usage

```
/security [scope]
```

`scope` = files, route, module or `diff` (default: current working-tree changes).

## Workflow

1. Scope: `git status` + `git diff` (never read `.env*`).
2. Load `security-review` + `cloudflare-security-audit`; apply `.agents/security-checklist.md` and `.agents/rules/secrets-and-pii.md`.
3. Review OWASP Top 10 + TradeNext specifics:
   - [ ] Admin routes protected; session cookies httpOnly/secure/sameSite
   - [ ] Zod validation on every API body/params
   - [ ] No raw SQL string interpolation; Prisma parameterized
   - [ ] No hardcoded secrets; no secrets/PII in logs or errors
   - [ ] XSS: escaped output, no unsafe `dangerouslySetInnerHTML`
   - [ ] Rate limiting, CSRF, CORS on public endpoints
   - [ ] Atomic transactions for money/portfolio writes
   - [ ] `npm audit` read-only when asked (no package installs)
4. Report by severity with file:line, impact, remediation.
5. Do not auto-fix; ask before changing code.

## Report Format

```markdown
# Security Review Report
**Scope:** ... · **Reviewed:** YYYY-MM-DD
## Summary
- Critical: X · High: Y · Medium: Z · Low: W · Risk: HIGH/MEDIUM/LOW
## Findings
### [Title]
**Severity:** ... **Location:** `file.ts:123`
**Issue / Impact / Remediation**
```

## Constraints

- No `.env*`; no secrets; no package/schema/env/prod changes; no auto git.
- Not tested unless run and observed.
