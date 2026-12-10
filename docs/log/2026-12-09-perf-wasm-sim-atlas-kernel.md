# Log: Zero-import WAT/WASM Spatial Kernel for `@arcward/sim/atlas`

- **Agent:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-wasm-sim-atlas-kernel` (off `origin/main` `c61411b5`)
- **Date:** 2026-12-09

## What Was Done

Added a zero-import WebAssembly spatial kernel for `packages/sim/src/atlas/` to accelerate 60 Hz cached arrival detection (`stepAtlas`) and batched angular ray-cone snapping (`snapFeatureOnRay` / `snapFeaturesOnRayBatch`), with transparent pure-TypeScript fallback:

- `packages/sim/src/atlas/wasm/atlas-kernel.wat` + `packages/sim/src/atlas/wasm/atlas-kernel.wasm`: `1,750` bytes (`<= 4,096 B`), zero host imports, single static 1-page (`65,536 B`) memory with zero `memory.grow`, exports `memory`, `scan_arrivals`, and `snap_ray`, IEEE-754 Veltkamp-split `%` remainder matching `@arcward/core` `deltaPosS` at `0`-ULP parity, and overflow-safe `$hypot2`/`$hypot3`.
- `packages/sim/src/atlas/wasm/build.ts` & `packages/sim/src/atlas/wasm/bytes.ts`: synchronous `wat2wasm` codegen + `--check` mode (`resolveWat2Wasm() !== null`-guarded so CI passes cleanly with or without `wat2wasm`).
- `packages/sim/src/atlas/wasm/runtime.ts`: pure-JS `B64_LUT` decoder (zero `atob` / Node `Buffer`), reusable 512-slot SoA buffer caching (`cachedOwner` + `version` invalidation across multi-world and batch use), `scanCachedAtlasArrivals`, `snapFeaturesOnRayBatch`, `snapObjectCandidatesWasm`, and transparent pure-TS fallback when `WebAssembly` is unavailable or instantiation throws.
- `packages/sim/src/atlas/state.ts` & `packages/sim/src/atlas/snap.ts`: wired `AtlasRuntime` per-tile SoA buffer sync + `scanCachedAtlasArrivals` in `stepAtlas`, zero-allocation `sampleScratch` reuse in `collectSurveyCandidates`, and `snapObjectCandidatesWasm` threshold routing (`candidates.length >= 24`) in `snapFeatureOnRay`.
- `packages/sim/src/atlas/wasm.test.ts`: binary budget (`<= 4,096 B`), zero-import & static 1-page assertions, `0`-ULP `Object.is` parity across seam wrapping, `> 512` chunk boundaries, tie-breakers (`score` -> `cosAngle` -> `dist` -> `id`), fallback tests (missing global, throwing `Module`), multi-world cache isolation, and Rule-9 `measureBudget` benchmarks.

## Measurements (`@arcward/perfkit` `measureBudget`)

- Binary size: `1,750` bytes (`<= 4,096 B` cap, `0` imports, `65,536` B static memory)
- 512-feature cached arrival scan (`scanCachedAtlasArrivals`): WASM `0.921 us` vs TS `2.989 us` (`3.25x` speedup; 10x Rule-9 CI cap `120 us`)
- 512-candidate batched ray-cone snap (`snapFeaturesOnRayBatch`): WASM `2.267 us` vs TS `4.695 us` (`2.07x` speedup; 10x Rule-9 CI cap `150 us`)
- 60 Hz `stepAtlas` with 512 cached features: WASM `18.466 us` vs TS `19.309 us` (`1.05x` end-to-end due to per-tick `World`/sector lookups outside the arrival loop; 10x Rule-9 CI cap `150 us`)

## Checks Verified

- `node packages/sim/src/atlas/wasm/build.ts --check`: passed (`1750 bytes (<= 4096)`)
- `pnpm --filter @arcward/sim exec biome check src/atlas`: passed (`9` files clean)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: passed
- `pnpm --filter @arcward/sim exec vitest run --project node src/atlas/atlas.test.ts src/atlas/wasm.test.ts`: passed (`2` files, `21` tests)
- `pnpm --filter @arcward/sim exec vitest run --project node`: passed (`67 passed | 1 skipped (68)`, `519 passed | 1 skipped (520)` — skipped test is `src/water/capture.test.ts`)
- `node tools/check/src/cli.ts`: passed (`17/17` checks)
- `pnpm --filter @arcward/web build`: built cleanly (`991ms`)
