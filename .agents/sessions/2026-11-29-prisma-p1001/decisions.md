# Decisions — Prisma P1001 Netlify build fix

- Branch: `fix/prisma-p1001-netlify-build` from `origin/main`.
- Failing step: `netlify.toml` `[build] command` first step `npx @prisma/prisma7@7 migrate deploy` → P1001 `pooled.db.prisma.io:5432`.
- Local check on `.env`: `npx prisma validate` OK; `npx prisma migrate status` OK (`localhost:5432`, 40 migrations, up to date); `npx @prisma/prisma7@7 migrate status` OK.
- `@prisma/prisma7@7` resolves to `@prisma/prisma7@7.10.1` bin `prisma7`; installed CLI is `prisma@7.10.1`. Not root cause; DB reachability is.
- Fix: remove `migrate deploy` from Netlify build. Run `npx prisma generate`, keep `preserve-mirror.mjs`, keep `quickbuild`. Migrations must be applied separately with `npx prisma migrate deploy` using reachable `DATABASE_URL`/`DIRECT_URL` (not pooled `pooled.db.prisma.io` for DDL; prefer direct `db.prisma.io`).
- No schema changes; no `.env` changes; no DB migration; no merge/deploy. Lint cleanup user-approved: register `@typescript-eslint`; `@typescript-eslint/no-explicit-any` off; `react-hooks/set-state-in-effect` + `react-hooks/immutability` warn; `npm run lint` 0 errors / 89 warnings. **No PII/secrets added; no `.env*` staged; no secret values printed.** Commit/push/PR-update user-requested.
