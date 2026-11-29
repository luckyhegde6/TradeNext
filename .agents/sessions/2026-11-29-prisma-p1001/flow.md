# Flow — Prisma P1001 Netlify build fix

1. `git checkout -b fix/prisma-p1001-netlify-build origin/main`.
2. Inspected `netlify.toml`, `package.json`, `prisma.config.ts`, `prisma/schema.prisma`, local env key presence without printing secrets.
3. `npx prisma version`, `npx prisma validate`, `npx prisma migrate status`, `npx @prisma/prisma7@7 migrate status` → local OK.
4. Edit `netlify.toml` build command + comment.
5. Verify `npx prisma generate` + `npm run quickbuild` locally; no migration applied.
6. Update docs (AGENTS.md, CHANGELOG, session) minimal.
7. Lint cleanup + `npx tsc` + `npm run test` + `npm run quickbuild` + `npm run lint` + Playwright e2e; update docs no PII/secrets; commit + push + update PR.
