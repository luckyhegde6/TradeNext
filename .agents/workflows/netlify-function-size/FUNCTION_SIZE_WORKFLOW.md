# Netlify Function-Size Check Workflow — reproduce → measure → reduce → re-verify → user deploy

> Reusable runbook for the 250 MB Netlify function-upload guard (v3.59.1 / v3.60.0 / v3.62.1).
> CI source of truth: `.github/workflows/netlify-function-size.yml`;
> assertion: `scripts/dev-checks/check-function-size.mjs`; deploy diagnosis companion:
> `.agents/docs/netlify-mcp-debug.md` + `netlify-deploy-debug` skill.
> **Local builds and CI checks only — no deploy, no prod changes, not tested by this doc pass.**

## 0. Where this runs

| Trigger | Command | Location |
|---------|---------|----------|
| Pull request to `main` | `npx --yes @netlify/build` then `node scripts/dev-checks/check-function-size.mjs` | GitHub Actions, `ubuntu-latest`, 30 min timeout, Postgres 16 service |
| Local reproduction | same two commands | developer machine, after `npm ci` |
| Actual deploy | user-controlled | Netlify / user; never an agent auto-deploy |

The guard builds exactly what Netlify bundles, then asserts every `.zip` under
`.netlify/functions` and `.netlify/functions-internal` is `< 250 * 1024 * 1024` bytes.
A build with **zero** function zips is a failure, not a pass.

## 1. Reproduce locally

```
npm ci
npx --yes @netlify/build
node scripts/dev-checks/check-function-size.mjs
```

- Use `@netlify/build` directly, not `npx netlify build`: a fresh checkout has no linked project ID, so the CLI errors `Could not find project ID`.
- Supply only the **CI placeholder** env values defined in `.github/workflows/netlify-function-size.yml` (local Postgres URL, local `NEXTAUTH_URL`, non-real CI auth secret, `CONTEXT=production`, `NETLIFY_SKIP_GIT=true`). Never read `.env*` or use real credentials.
- DB migration is deliberately **separate** from this build. The build runs `prisma contract emit` + `quickbuild` + plugin bundling; no `prisma db migrate` inside Netlify (P1001).

## 2. Interpret the failure

- `FAIL: <dir>/<name>.zip = <size> MB (exceeds 250 MB Netlify limit)` — the named function is over budget; identify what it pulls in.
- `no function zips found — did npx netlify build run successfully?` — the build failed before zipping; fix the build first.
- Known large-bundle causes and the fixes already used in this repo: standalone Scheduled/Background worker functions (removed in v3.60.0), missing `outputFileTracingExcludes` / `serverExternalPackages`, and plugin drift (`@netlify/plugin-nextjs` pinned to `5.15.8` via `[[plugins]] pinned_version = "5"`).
- **Do not reintroduce** `scripts/predeploy/prune-standalone.mjs` or its `[turbopack]_runtime.js` patch: it broke Linux SSR with `500` even though upload succeeded.
- Do not "fix" the gate by raising the 250 MB limit, skipping the check, or editing the assertion.

## 3. Reduce and re-verify

1. Make the smallest bundle change; keep build command = `prisma contract emit && preserve-mirror && quickbuild` on Netlify.
2. Re-run the two commands from step 1 and keep the `ok:` lines as evidence.
3. Run the remaining local gates that the change touches: `npx tsc --noEmit`, `npm run test` (alone), `npm run lint`, `npm run quickbuild`.
4. Record before/after zip sizes, commands and outputs in `flow.md` and in the PR evidence; apply `docs-updater` if behavior or commands changed.

## 4. Deploy stays user-owned

- If CI is green but the live deploy still fails, use `netlify-deploy-debug` / Netlify MCP to read the deploy log; do not guess from the PR check alone.
- Merge and deploy are **never** agent actions. No auto git, no push, no `gh pr merge`.

## Anti-patterns

- Running `npx netlify build` without a linked project; running `prisma db migrate` in the build.
- Treating "no zips found" as a pass, or pruning the standalone runtime patch back in.
- Claiming a deploy succeeded because a local bundle check passed.

## Sources

`.github/workflows/netlify-function-size.yml` · `scripts/dev-checks/check-function-size.mjs` · `netlify.toml` · `package.json` · `AGENTS.md` v3.59.1–v3.62.1 · `.agents/docs/netlify-mcp-debug.md`
