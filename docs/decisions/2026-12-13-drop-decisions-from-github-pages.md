# Drop Static `/decisions/` Page from GitHub Pages

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (2026-12-13 conversation)

## Context

`docs/decisions/2026-12-13-github-pages-static-homepage.md` established Arcward's static GitHub
Pages site (`https://paulkinlan.github.io/ring-world/`, published from `main:/docs`) and included
a compiled `/decisions/` subpage (`docs/decisions/index.html`, ~141 kB of generated HTML) listing
accepted architectural decision records (ADRs) from `docs/decisions/*.md`.

Internal ADR records are meant for contributors working in the repository rather than public
visitors exploring the game, architecture, benchmarks, and player changelog. Publishing a large
generated archive page on GitHub Pages adds repo churn whenever an ADR lands and exposes internal
process records on the public site without clear visitor value.

## Decision

1. **Remove `/decisions/` from the GitHub Pages static site:**
   Stop generating `docs/decisions/index.html` in `tools/site/build.ts`, delete the committed
   `docs/decisions/index.html` file, and remove all `/decisions/` navigation, footer, and homepage
   bento links across the remaining published pages (`/`, `/architecture/`, `/research/`, and
   `/changelog/`). Point the third homepage bento card directly to `./changelog/`.
2. **Keep all `docs/decisions/*.md` ADR files in git:**
   Every existing and future Markdown ADR under `docs/decisions/*.md` remains canonical in the
   repository and continues to be enforced by `tools/check/src/decisions.ts` (`AGENTS.md` Rule 4).
3. **Fix invalid CSS in `docs/site.css`:**
   Correct `.deferred-section` in `tools/site/site.css` (and regenerated `docs/site.css`) from the
   invalid `contain-intrinsic-size: auto none auto 420px;` declaration to valid
   `contain-intrinsic-size: auto 420px;`, and trim unused decision-archive CSS rules.

## Consequences

- `https://paulkinlan.github.io/ring-world/` publishes four focused static pages (`/`,
  `/architecture/`, `/research/`, and `/changelog/`) with zero broken links and ~141 kB less
  generated HTML in `docs/`.
- Adding or updating `docs/decisions/*.md` no longer forces regenerating `docs/decisions/index.html`
  or `docs/index.html`.
- `verifyCommittedSite` in `tools/site/build.ts` enforces that `docs/decisions/index.html` stays
  absent while `docs/decisions/*.md` remain untouched in git.
