# Work Log: Fix Missing `virtual:arcward-flag-hub-catalog` in Bench Flag Manifest Plugin (`#5779`)

- **Date:** 2026-12-13
- **Issue:** `#5779` (also resolves duplicate `#5778`, `main-red` regression after `#5751`)
- **Branch:** `antigravity/fix-5779-flag-hub-catalog`

## Root Cause

`#5751` introduced `virtual:arcward-flag-hub-catalog` in `apps/web/dev/flag-manifest.ts` and statically imported it from `apps/web/src/flag-hub/boot.ts` and `apps/web/src/flag-hub/presets.ts`. Because `tools/bench/src/server.ts` builds `apps/web/src/bench/runner.html` with `configFile: false` and uses its Layer-8 mirror `benchFlagManifestPlugin` (`tools/bench/src/flag-manifest.ts`), Rolldown failed on `virtual:arcward-flag-hub-catalog`, breaking `tools/bench/src/server.test.ts` on `main`.

## Changes Made

- `tools/bench/src/flag-manifest.ts` (`512 <= 600` LOC): Added `FLAG_HUB_CATALOG_VIRTUAL_ID` (`virtual:arcward-flag-hub-catalog`), `evalStringArray` plus template/binary string expression support in `evalNodeValue`, `task`/`turnsOn`/`hub` metadata extraction, and `renderFlagHubCatalogModule` in `benchFlagManifestPlugin` (`resolveId`, `load`, and `configureServer` HMR invalidation).
- `tools/bench/src/server.test.ts`: Added unit coverage verifying `benchFlagManifestPlugin` resolves and loads `virtual:arcward-flag-hub-catalog` and keeps `startPrebundledBenchServer` green.

## Verification

- `pnpm --filter @arcward/tool-bench typecheck`, `lint`, and `test:node`: run after final edit (`server.test.ts` + full node suite pass).
- `env -u CI pnpm check --strict`: exact-head verification recorded on PR.
