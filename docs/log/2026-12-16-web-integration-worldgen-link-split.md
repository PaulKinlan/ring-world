# Session Log: Modularize `apps/web/src/integration/worldgen-link.ts` (#7040)

- **Issue:** `#7040` (`Refs #5374`)
- **Branch:** `antigravity/web-integration-worldgen-link-split-7040`

## What changed

Split the 1,586-LOC god file `apps/web/src/integration/worldgen-link.ts` into cohesive, strictly acyclic `<= 600` LOC modules under `apps/web/src/integration/worldgen-link/`, preserving 100% of value/type exports, lazy `@arcward/worldgen` loading (`import type` only), worker `MessagePort` / `JobPool` protocol behavior, and `?flags=overview-plants` dynamic tinter isolation:

1. `apps/web/src/integration/worldgen-link/types.ts` — Shared constants, public `WorldgenLink` / `WorldgenLinkOptions` / `GenPool` / `OverviewTexelPatch` interfaces, pass capability predicates (`takes*`, `suppressesFlatWater`, `resolveTerrainTileSource`, `providesResidentHeight`), `safePassInvoke`, `removeId`, and `defaultOpfsCache`.
2. `apps/web/src/integration/worldgen-link/water-tiles.ts` — `createWaterTileTracker` encapsulating quadtree water-coverage & GPU slot residency tracking (`waterCovered`, `waterResident`, `wetUploadSeq`) and covered-ancestor pruning.
3. `apps/web/src/integration/worldgen-link/waterfalls.ts` — `extractPackedWaterfallProvince` D8/feature unpacker and `createWaterfallsStreamer` focus-windowed `WaterfallsPass` streaming coordinator.
4. `apps/web/src/integration/worldgen-link/overview-groves.ts` — `createOverviewUploader` encapsulating `?flags=overview-plants` tinter invocation, planted arch grove overlays, incremental `patchOverview` delta diffing, and `renderGroves.subscribe`.
5. `apps/web/src/integration/worldgen-link/overview-inland.ts` — `createOverviewInlandManager` encapsulating overview row-band job scheduling, OPFS/LRU caching, and budgeted inland water province streaming.
6. `apps/web/src/integration/worldgen-link.ts` — Public barrel re-exporting all original symbols (including `worldgen-height-sampler.ts` and `worldgen-prefetch.ts` re-exports) and `linkWorldgen(opts)` lifecycle orchestration (`onInit`, `onRing`, `onView`, `onStop`, `onPasses`, lazy worldgen loading, and dynamic `../overview-plants/tinter.ts` loader).
7. `apps/web/src/integration/worldgen-link-barrel.test.ts` — Regression tests verifying runtime export parity, `<= 600` LOC ceiling per module, acyclic module import DAG, and zero static/dynamic `@arcward/worldgen` runtime imports.
8. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"apps/web/src/integration/worldgen-link.ts": 1586` (`-1,586` cap LOC).

## Checks & measurements

### Pre-Stage-1 targeted checks (before `origin/main` sync)
- `pnpm --filter @arcward/web typecheck`: passed.
- `pnpm --filter @arcward/web exec vitest run src/integration/ src/overview-plants/tinter.test.ts src/skeleton/scenery-defaults.test.ts dev/worklet-dist.test.ts`: `17` files passed (`166` tests passed), including `dev/worklet-dist.test.ts` (`worklets=35 jsAssets=675 preloads=7 bootClosure=54 renderClosureGz=125653 defaultPassesClosureGz=348865`).
- `node tools/check/src/cli.ts`: all 24 repo checks passed with zero warnings.

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- Pending commit + `origin/main` merge + clean `env -u CI pnpm check --strict --browser=none`.
