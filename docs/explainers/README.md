# Visual explainers

Every spec-based implementation and every bug fix ships with a visual explainer: a self-contained HTML walkthrough with screenshots of each step or action.

## Naming and layout

| What | Where |
|---|---|
| Detailed spec / bug-fix explainers | `docs/explainers/specs/<spec-id>-<slug>.html` or `docs/explainers/specs/<YYYY-MM-DD>-<bugfix-slug>.html` |
| High-level overview guides only | `docs/explainers/*.html` (e.g. `admin-pages-and-apis.html`, `user-pages-and-apis.html`, `platform-capabilities.html`, `index.html`) |
| Assets | `docs/explainers/images/<same-id>/` (one folder per explainer) |
| Templates | `docs/explainers/_template.html` (overview) · `docs/explainers/specs/_spec-template.html` (spec) |

Examples: `specs/spec54-55-implementation.html` + `images/spec54-55/`; `admin-pages-and-apis.html` stays at the root as a high-level guide.

## Bulk spec explainers

When covering every spec under `.agents/specs/`, generated explainers go in `docs/explainers/specs/<spec-basename>.html` and share `docs/explainers/specs/_style.css` (a shared stylesheet is the documented exception to the self-contained rule for this bulk set). The template is `docs/explainers/specs/_spec-template.html`. Detailed explainers for a single spec or bug fix also belong in `specs/`; keep only high-level overview guides at the root.

Rules for the bulk set:

- One explainer per spec; a capability + spec pair for the same feature is one explainer that links both.
- A real image is used only when it clearly matches the spec's surface, captioned with its true capture date and "may predate the final spec state".
- With no matching capture, the page includes an inline flow diagram reconstructed from the spec text and says plainly that no UI capture exists. Never fabricate a screenshot.
- Verification rows say "not re-run in this pass" unless the spec itself records evidence.

## Image rules

- **WebP** by default (quality ~0.82); fall back to JPG when a tool cannot produce WebP. No PNGs in new explainers.
- Cap the long edge at ~1600 px before saving; full-page admin screenshots are the usual case.
- Descriptive file names with an ordered prefix: `01-signin.webp`, `09-scan-drilldown.webp`.
- One asset folder per explainer; delete unreferenced images.

A conversion with no package install: open the PNGs through a local static server in Chromium (Playwright), draw each to a canvas and export `canvas.toDataURL("image/webp", 0.82)`; decode the base64 with Node. Only install an image package if the user approves it.

## Bug fixes: before and after

A bug-fix explainer must show the **before** state (broken UI/log/API output) and the **after** state (fixed), side by side, with a one-line caption of what changed and the verification command/output that proves it. Use the `.compare` block in the template.

## Content checklist

- Header: title, date, branch, spec/issue link, what was verified.
- Verification table: every gate actually run (tsc, Jest, lint, build) with observed output.
- Capture setup: local production build, admin session, seeded data (never production writes).
- Numbered steps: one action per step, one screenshot per action, caption says what the action does.
- Findings/caveats: defects found, unverified sources, anything skipped.
- Bug fixes: before/after pair plus the root cause.

## Production boundary

Explainers are repo-internal documentation, not app content:

- They live under `docs/`, outside `app/` and `public/`, so Next.js never builds, renders or serves them.
- Never import an explainer into app code and never copy it into `public/`.
- `app/robots.ts` already disallows `/docs/` for crawlers as defense-in-depth.
- Verify with `git status` that only `docs/explainers/**` changed for the guide itself.
