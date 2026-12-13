# 2026-12-13 — Drop `/decisions/` from GitHub Pages & Fix `site.css`

- Agent: `antigravity pages-trim` (`gemini-4-neon`)
- Branch: `antigravity/feat-drop-decisions-from-gh-pages`
- Decision: `docs/decisions/2026-12-13-drop-decisions-from-github-pages.md` (accepted by Paul, amending `2026-12-13-github-pages-static-homepage.md`)

## What changed

1. **Removed `/decisions/` page generation (`tools/site/`):**
   - Removed `docs/decisions/index.html` emission from `tools/site/build.ts` and added a guard in
     `verifyCommittedSite` / `writeSiteFiles` so the retired static file stays deleted without
     touching any `docs/decisions/*.md` ADR files.
   - Removed `renderDecisionsPage` and decision-archive parser dead code from
     `tools/site/pages-archive.ts` and `tools/site/parse-docs.ts`.
   - Removed `Decisions` from primary navigation and footer in `tools/site/templates.ts`, pointed
     the third homepage bento card directly to `./changelog/` in `tools/site/pages-home.ts`
     (renaming the SVG helper to `bentoChangelogSvg` in `tools/site/diagrams.ts`), and updated the
     changelog hero secondary CTA from `../decisions/` to `../architecture/` (and eyebrow `03 /`).
2. **Fixed `site.css` and trimmed unused decision-archive styles:**
   - Fixed `.deferred-section` in `tools/site/site.css` from invalid
     `contain-intrinsic-size: auto none auto 420px;` to valid
     `contain-intrinsic-size: auto 420px;`.
   - Removed unused `.anchor-pill*` and `.decision-*` selectors from `tools/site/site.css`.
3. **Regenerated `docs/` output and updated tests:**
   - Ran `node tools/site/build.ts`, removing `docs/decisions/index.html` (~141 kB) and updating
     `docs/site.css`, `docs/index.html`, `docs/architecture/index.html`, `docs/research/index.html`,
     and `docs/changelog/index.html`.
   - Updated `tools/site/build.test.ts` to assert 4 generated HTML pages, zero links to
     `/decisions/`, absence of `docs/decisions/index.html`, retention of `docs/decisions/*.md`, and
     valid `contain-intrinsic-size: auto 420px;` in `docs/site.css`.
4. **Logged ADR:**
   - Added accepted decision record `docs/decisions/2026-12-13-drop-decisions-from-github-pages.md`.

## Verification

- `node tools/site/build.ts` and `node tools/site/build.ts --check`: passed
- `node --test tools/site/build.test.ts`: passed
- `pnpm check`: recorded on the PR comment for the final commit
