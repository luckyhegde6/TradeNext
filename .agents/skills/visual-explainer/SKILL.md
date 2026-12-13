---
name: visual-explainer
description: Create and maintain HTML visual explainers with compressed screenshots for every TradeNext spec-based implementation and bug fix - capture each step on the local production build, convert images to WebP without installing packages, keep one asset folder per explainer under docs/explainers/images/<id>/, and never ship the explainers to production.
metadata:
  audience: agents
  workflow: documentation
---

# Visual Explainer (TradeNext)

Every spec-based implementation and every bug fix ships with a self-contained HTML explainer: numbered steps, one screenshot per action, observed gate results, and honest caveats. The convention is `docs/explainers/README.md`; the skeleton is `docs/explainers/_template.html`.

## When to use

- After implementing any `.agents/specs/NN-*.md` feature.
- After fixing any bug (before/after pair required).
- When asked to document an existing spec or feature visually.

## Output contract

| Item | Rule |
|---|---|
| HTML | Detailed: `docs/explainers/specs/<spec-id>-<slug>.html` or `docs/explainers/specs/<YYYY-MM-DD>-<bugfix-slug>.html`. High-level overview guides only stay in `docs/explainers/`. |
| Assets | `docs/explainers/images/<same-id>/` — one folder per explainer |
| Format | **WebP** quality ~0.8 (JPG fallback). No new PNGs. |
| Names | Ordered: `01-signin.webp`, `02-dashboard.webp`, `before-...`, `after-...` |
| Content | Header, gate table, capture setup, numbered steps, findings, footer |
| Verify | Open the HTML and confirm every `<img>` has `naturalWidth > 0` |

## 1. Capture setup

1. Build and run the app locally: `npm run quickbuild` then `npm run start` (never capture on production).
2. Seed local data only when a page needs it (`docker exec tradenext-db-1 psql ...` with a fixture file). Never write to production.
3. Sign in with the sandbox admin/demo account via Playwright.
4. Visit each page, perform one action, take one screenshot with a descriptive filename.

## 2. Convert to WebP without a package

No image library is installed by default. Use the existing Chromium:

1. Serve the docs folder with a tiny static Node server (or reuse the dev server).
2. In a Playwright page on that origin, draw each image to a canvas and export WebP:

```js
const img = new Image();
img.src = "/images/<id>/01-step.png";
await img.decode();
const c = document.createElement("canvas");
c.width = img.naturalWidth; c.height = img.naturalHeight;
c.getContext("2d").drawImage(img, 0, 0);
const base64 = c.toDataURL("image/webp", 0.82).split(",")[1];
```

3. Save the base64 map to a file, then decode with Node:

```js
const fs = require("fs");
const map = JSON.parse(fs.readFileSync(".context/out/webp-images.json", "utf8"));
for (const [name, b64] of Object.entries(map)) fs.writeFileSync(`docs/explainers/images/<id>/${name}`, Buffer.from(b64, "base64"));
```

4. Update the HTML references to `.webp`, delete the originals, and re-check every image.

Only install an image package when the user explicitly approves it.

## 3. Write the HTML

Copy `docs/explainers/_template.html` and fill the placeholders. Rules:

- One action per step, one screenshot per action; the caption says what the action does.
- Gate table lists only commands actually run, with the observed output.
- Bug fixes use the `.compare` block: **before** (broken UI/log/API) and **after** (fixed), plus root cause and the verification command.
- Specs list what shipped, where it lives (files/routes), and what is not checked.
- Findings and caveats are explicit; never invent a number, a screenshot or a passing test.
- Dark/light support, responsive to 375 px, `alt` text on every image.

## 4. Verify

- Open the page and assert all images load:

```js
[...document.images].every((i) => i.complete && i.naturalWidth > 0)
```

- `git status` shows only `docs/explainers/**` for the guide itself.
- Delete unreferenced assets.

## 5. Production boundary

- `docs/` is outside `app/` and `public/`: Next.js never builds, renders or serves it.
- Never import an explainer into app code and never copy it into `public/`.
- `app/robots.ts` already disallows `/docs/` as defense-in-depth.

## 6. Generating explainers for many specs

When asked to cover every spec under `.agents/specs/`:

1. Inventory the files (skip `README.md`; a capability + spec pair for the same feature is one explainer, linked).
2. Classify each: `captured` (a matching screenshot exists), `code-only` (no current UI capture), `superseded` (point at the newer spec).
3. For `captured`, use the real image with its true capture date. For `code-only`, include an inline styled flow diagram and the code/test surface, and state plainly that no UI capture exists. **Never fabricate a screenshot.**
4. Split the spec list into disjoint batches and dispatch one subagent per batch with exact output filenames; no two batches touch the same file.
5. Review a sample and verify every image reference.

## Checklist

- [ ] HTML + asset folder created with the shared id
- [ ] Every image WebP/JPG and referenced from the HTML
- [ ] Gate table only has observed results
- [ ] Before/after pair present for bug fixes
- [ ] All images verified to load
- [ ] Nothing added to `public/` or imported into app code
