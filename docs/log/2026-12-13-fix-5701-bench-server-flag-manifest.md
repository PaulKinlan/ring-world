# 2026-12-13: Fix `virtual:arcward-flag-manifest` Resolution in `@arcward/tool-bench` Servers (`Closes #5701`)

- **Date:** 2026-12-13
- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5701-bench-server-flag-manifest`
- **Issue:** `#5701` (`found` bug blocking Wave 41 `#5692` and full-workspace `pnpm check --strict`)

## Root Cause

`PR #5560` introduced the `virtual:arcward-flag-manifest`, `virtual:arcward-default-flags-lazy`, and `virtual:arcward-optin-flags-lazy` virtual modules generated from `apps/web/src/flags/*.ts`, mounted inside `apps/web`'s Vite and Vitest configs. Both `startPrebundledBenchServer()` and `startBenchServer()` in `tools/bench/src/server.ts` invoke Vite/Rolldown with `configFile: false`, so bundling `apps/web/src/bench/runner.html` and running Vite dev transforms failed to resolve those virtual modules.

## Changes Made

1. **`tools/bench/src/flag-manifest.ts` (`<= 410` LOC):**
   - Added a self-contained layer-8 `benchFlagManifestPlugin(repoRoot)` helper matching `apps/web/dev/flag-manifest.ts` and sibling `benchSurfacesPlugin` / `benchModelsPlugin` (`tools/check/src/imports.ts` package boundaries preserved; uses `vite`'s `parseAst` + `transformWithOxc`).
   - Resolves and serves `virtual:arcward-flag-manifest`, `virtual:arcward-default-flags-lazy`, and `virtual:arcward-optin-flags-lazy` from `<repoRoot>/apps/web/src/flags/*.ts` (returning empty manifests cleanly on minimal temp fixture roots lacking `apps/web/src/flags`).
2. **`tools/bench/src/server.ts` (`288` LOC):**
   - Mounted `benchFlagManifestPlugin(repoRoot)` in both `startPrebundledBenchServer` (`build(...)`) and `startBenchServer` (`createViteServer(...)`).
3. **`tools/bench/src/server.test.ts` (`218` LOC):**
   - Verified `startPrebundledBenchServer` bundles `apps/web/src/bench/runner.html` cleanly and added dev-transform assertions confirming all 3 virtual flag-manifest modules (`BOOT_FLAG_DESCRIPTORS`, `DEFAULT_APPLY_FLAGS`, `OPTIN_LAZY_FLAGS`) resolve cleanly under `startBenchServer`.

## Verification

- `pnpm --filter @arcward/tool-bench lint`: passed (`102` files, `36ms`)
- `pnpm --filter @arcward/tool-bench typecheck`: passed (`0` errors)
- `pnpm --filter @arcward/tool-bench test:node`: `16/16` files, `91/91` tests passed
- Full off-GPU strict check (`TURBO_FORCE=true pnpm check --strict --browser=none`) and queued `[chromium-slot]` strict check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) recorded on the PR.
