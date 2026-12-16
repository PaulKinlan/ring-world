# Session Log: Modularize `apps/web/src/integration/worldgen-link.ts` (#7040)

- **Issue:** `#7040` (`Refs #5374`)
- **Branch:** `antigravity/web-integration-worldgen-link-split-7040`

## What changed

Split the 1,586-LOC god file `apps/web/src/integration/worldgen-link.ts` into cohesive, strictly acyclic `<= 600` LOC modules under `apps/web/src/integration/worldgen-link/`, preserving 100% of value/type exports, lazy `@arcward/worldgen` loading (`import type` only), worker `MessagePort` / `JobPool` protocol behavior, and `?flags=overview-plants` dynamic tinter isolation:

1. `apps/web/src/integration/worldgen-link/types.ts` (`310` LOC) — Shared constants, public `WorldgenLink` (extending `RenderWorkerHooks`) / `WorldgenLinkOptions` / `GenPool` / `OverviewTexelPatch` interfaces, pass capability predicates (`takes*`, `suppressesFlatWater`, `resolveTerrainTileSource`, `providesResidentHeight`), `safePassInvoke`, `removeId`, and `defaultOpfsCache`.
2. `apps/web/src/integration/worldgen-link/water-tiles.ts` (`148` LOC) — `createWaterTileTracker` encapsulating quadtree water-coverage & GPU slot residency tracking (`waterCovered`, `waterResident`, `wetUploadSeq`) and covered-ancestor pruning.
3. `apps/web/src/integration/worldgen-link/waterfalls.ts` (`308` LOC) — `extractPackedWaterfallProvince` D8/feature unpacker and `createWaterfallsStreamer` focus-windowed `WaterfallsPass` streaming coordinator.
4. `apps/web/src/integration/worldgen-link/overview-groves.ts` (`208` LOC) — `createOverviewUploader` encapsulating `?flags=overview-plants` tinter invocation, planted arch grove overlays, incremental `patchOverview` delta diffing, and `renderGroves.subscribe`.
5. `apps/web/src/integration/worldgen-link/overview-inland.ts` (`450` LOC) — `createOverviewInlandManager` encapsulating overview row-band job scheduling, OPFS/LRU caching, and budgeted inland water province streaming.
6. `apps/web/src/integration/worldgen-link.ts` (`499` LOC; was `1,586` LOC) — Public barrel re-exporting all original symbols (including `worldgen-height-sampler.ts` and `worldgen-prefetch.ts` re-exports) and `linkWorldgen(opts)` lifecycle orchestration (`onInit`, `onRing`, `onView`, `onStop`, `onPasses`, lazy worldgen loading, and dynamic `../overview-plants/tinter.ts` loader).
7. `apps/web/src/integration/worldgen-link-barrel.test.ts` (`93` LOC) — Regression tests verifying runtime export parity, `<= 600` LOC ceiling per module, acyclic module import DAG, and zero static/dynamic `@arcward/worldgen` runtime imports.
8. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"apps/web/src/integration/worldgen-link.ts": 1586` (`-1,586` cap LOC).

## Checks & measurements

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- Tested merged commit `4d0dfefdf` (`origin/main@cb94a7156` merged in cleanly):
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`
  - `repo checks`: `24/24` passed in `3.1 s` (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `wasm-bounds`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`, `flag-lifecycle`, `shared-browser-sync`, `no-model-names`, `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: `7/7` tasks succeeded in `34.08 s` (`@arcward/tool-check:lint`, `@arcward/tool-check:typecheck`, `@arcward/tool-check:test:node`, `@arcward/web:build`, `@arcward/web:test:node` `496` files / `2,971` tests passed).
  - `bundle-budget ratchet (post-build)`: passed.
  - `pnpm check passed on 4d0dfefdf in 38 s`.
### Stage-2 (full `pnpm check` incl. browser tests)
- Merged `origin/main@7eab5f258` cleanly (`aad4021ab`), keeping `tools/check/src/ratchets/god-files-allowlist.json` cleanly synced with all prior graduations removed alongside `apps/web/src/integration/worldgen-link.ts`.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on `aad4021ab`:
  - `repo checks`: `24/24` passed in `4.4 s`.
  - `bundle-budget ratchet (post-build)`: passed.
  - `browser tests (full: @arcward/collector, @arcward/web)`: `3/3` tasks passed in `94.8 s` (final `@arcward/web:test:browser` Chromium project `22 passed | 1 skipped (23)` / `76 passed | 2 skipped (78)` — pre-existing untouched `skeleton-shared.browser.test.ts` skip).
  - `pnpm check passed on aad4021ab in 132 s` (`CHROMIUM_PROCS=0`).
- Synced this log and re-verified `env -u CI pnpm check` passes on the final head commit.
