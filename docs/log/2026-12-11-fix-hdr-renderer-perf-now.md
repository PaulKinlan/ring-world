# 2026-12-11 — `fix-hdr-renderer-perf-now` (`Closes #5084`, `main-red` fix for `5a561a76e`)

- **Tool / Model:** Antigravity (`render-post`, `auto`)
- **Issue:** `Closes #5084` (`main-red` `perf-now` guard failure on `origin/main` `5a561a76e`)
- **Branch:** `antigravity/fix-hdr-renderer-perf-now` (off `origin/main` `5a561a76e`)

## What Changed

- Replaced `r.frame(performance.now())` with `r.frame(Date.now())` in `packages/render/src/hdr/renderer.browser.test.ts:42` (`settle`), fixing the `tools/check` `perf-now` repo-check failure introduced on `origin/main` (`5a561a76e`, `PR #4977`).

## Verification

- `node --experimental-strip-types tools/check/src/cli.ts`: **`19/19` repo checks passed** (incl. `perf-now`).
- `biome check packages/render/src/hdr/renderer.browser.test.ts`: clean (`0` errors).
- `tsc --noEmit -p packages/render/tsconfig.json`: clean (`0` errors).
- `pnpm check --browser=none`: **PASS** (`19/19` repo checks, `7/7` tasks — `@arcward/render:lint`, `typecheck`, `test:node`; `@arcward/web:lint`, `typecheck`, `test:node` **`323/323` / `1,903/1,903`**, `build`).
