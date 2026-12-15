# Log: fix(site) stop generating docs/.nojekyll in tools/site/build.ts (#6431)

- **Branch:** `antigravity/fix-6431-site-build-nojekyll` (branched from `origin/main@21ee29b92`)
- **Issue:** `#6431`
- **Role:** `[antigravity m4-bundle]`

## What changed

- **`tools/site/build.ts`**: Removed `docs/.nojekyll` from `buildSiteFiles()` and added it to `REMOVED_SITE_FILES` (aligning with `#6223` so Jekyll renders `docs/log/**` and `docs/` markdown pages cleanly as HTML on GitHub Pages without creating an untracked `docs/.nojekyll` on build).
- **`tools/site/build.test.ts`**: Updated `expectedFiles` and added an explicit assertion that `docs/.nojekyll` remains absent.
