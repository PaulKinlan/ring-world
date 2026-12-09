# 2026-12-09 — `perf(worldgen/terrain,wasm)` scalar heightfield kernel (`#1628`)

**Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `render-taa`)
**Issue:** `#1628`

## Profiling findings (`origin/main@c0fc8d20`)

While auditing `#3929` item 4 targets (`worldgen-model-sites`, `worldgen/lore`, `packages/noise`, `packages/worldgen/src/terrain`):
- `worldgen/lore`: already sub-ms (`generateRingHistory = 57.11 us/call`, `generateSiteInscription = 3.26 us/call`, Node Vitest).
- `packages/noise`: already ships `packages/noise/src/wasm/` (`fbm2Wasm`, `ridged2Wasm`, tile & batch kernels).
- `models/sites.ts` (`modelSitesFor`, L2 = `0.0538 ms/tile`, L7 = `0.6719 ms/tile` on `great` `wrecked`): `standingHeight` evaluates `groundAndWaterAt` up to 5x per candidate.
- `terrain/wasm/terrain-kernel.wasm` (`3,908 B`) only accelerates 67x67 tile generation (`fillTileBaseHeights`, `classifyTileMaterials`), leaving scalar `evalBaseHeightNormalised` pure TS, so scalar terrain, player collision sweeps (`groundFor.sweepCapsule`), terrain raycasts (`raycastGround`), and model-site placement (`modelSitesFor`) paid full JS fBM/ridged/Voronoi overhead on every call.

## Implementation

1. Added companion synchronous WAT/WASM module `packages/worldgen/src/terrain/wasm/scalar-kernel.wat` -> `scalar-kernel.wasm` (**`3,329 B` <= `4,096 B`**) and updated `packages/worldgen/src/terrain/wasm/build.ts` + `bytes.ts` to compile and validate both `terrain-kernel.wasm` (`3,908 B`) and `scalar-kernel.wasm` (`3,329 B`).
2. `scalar-kernel.wat` implements `evalBaseHeight(ts0, s, u, octaveEnd)` and `resetCache()` in 1 WASM memory page (64 KiB):
   - Direct WASM-to-WASM imports of `@arcward/detmath` `dsin` and `dcos` (primed in `scalar-runtime.ts` before instantiation for zero JS math trampoline).
   - Builder macro layout (`fbm2` 3 octaves) + `dcos` symmetry bands + exact `smoothstep(0.78, 1.0, |uNorm|)` rim spill.
   - Ring-wide 9-cell jittered Voronoi province blend with `(prevIx, prevIy)` cache invalidated via `resetCache()` on ring-context switch, reusing Voronoi hashes across nearby queries (`sweepCapsule`, `raycastGround`, `modelSitesFor` probes).
   - Single-field `fbm2` fast path when `ridgeWeight == 0`, fused `fbm2 + ridged2` octaves sharing floor/fade/wrap when `ridgeWeight > 0`, and `octaveEnd`-0 split `dsin` terracing only when any blended province has `terraceStepM > 0`.
3. Added `packages/worldgen/src/terrain/wasm/scalar-runtime.ts` (`getTerrainScalarWasmBytes`, `getTerrainScalarWasmModule`, `seedTerrainScalarWasmModule`, `isTerrainScalarWasmAvailable`, `setForceTerrainScalarTsFallback`, `evalBaseHeightScalarWasm`) guarding finite & safe coordinate bounds (`|ts0|, |s| < 1e14`, `|u| < 1e9`, integer `octaveEnd` in `[0, TERRAIN_OCTAVES]`).
4. Wired `evalBaseHeightScalarWasm` into `evalBaseHeightNormalised` in `packages/worldgen/src/terrain/layers.ts`, exporting pure-TS `evalBaseHeightNormalisedTs` so `generateTileTs` in `packages/worldgen/src/terrain/tile.ts` preserves genuine pure-TS reference timings in `terrain/wasm.test.ts` and `workerd` falls back cleanly.
5. Added `packages/worldgen/src/terrain/wasm-scalar.test.ts` covering `<= 4,096 B` module validation, `0-ULP` bit-exact parity (`Object.is`) across all 5 ring classes (`great`, `orbital`, `small`, `tuned`, `bishop`), `pristine` & `wrecked`, `octaveEnd` in `{0, 1, 3, 6, 12}`, rim spill, negative `s` wraps, alternating rings, `workerd` fallback (`setForceTerrainScalarTsFallback`), extreme-coordinate guards, and `@arcward/perfkit` `measureBudget` Rule-9 (`10x`) budget checks (`0` raw `performance.now()`).

## Measurements

### Pure TS vs Scalar WASM (`packages/worldgen` Vite SSR Node benchmark, `great` `wrecked`, identical checksum `-8095150.4`)

| Workload | Pure TS (`forceTsFallback=true`) | Scalar WASM (`3,329 B`) | Speedup |
| --- | --- | --- | --- |
| `evalBaseHeightNormalised(..., 12)` | `7.814 us/call` | **`0.553 us/call`** | **`14.1x`** |
| `heightAt` (`BUDGETS.heightAtUs = 5 us`) | `14.847 us/call` | **`1.771 us/call`** | **`8.38x`** |
| `modelSitesFor` L2 (`BUDGETS.modelSitesMs = 1 ms`) | `0.1089 ms/tile` | **`0.0125 ms/tile`** | **`8.71x`** |
| `groundFor(ctx).sweepCapsule` (`200` sweeps) | `329.352 ms` (`1.647 ms/sweep`) | **`21.128 ms` (`0.106 ms/sweep`)** | **`15.6x`** |
| `raycastGround` (`200` grazing 2 km rays) | `879.302 ms` (`4.397 ms/ray`) | **`143.561 ms` (`0.718 ms/ray`)** | **`6.12x`** |

### Vitest (`@arcward/worldgen` Node)
- `src/terrain/wasm-scalar.test.ts` `4/4` PASS:
  `heightAt=2.211 us (budget 5 us), sweepCapsule=0.083 ms, raycastGround=1.447 ms, modelSitesFor=0.0128 ms (budget 1 ms)` (`@arcward/perfkit` `measureBudget`).
- Full `@arcward/worldgen --project node`: `57 passed | 1 skipped (58)` (`311 passed | 1 skipped (312)`, `13.85 s`, all golden & seam tests PASS; `terrain/wasm.test.ts` `generateTile L0`: `great 16.44x`, `orbital 8.89x`, `small 17.23x`, `tuned 4.69x`).
- `node packages/worldgen/src/terrain/wasm/build.ts --check`: PASS (`terrain-kernel.wasm` `3,908 B`, `scalar-kernel.wasm` `3,329 B`).
- `node tools/check/src/cli.ts`: PASS (`layers..exports`).
- `pnpm turbo run typecheck lint --affected`: `6/6` packages PASS (`1.331 s`).
- `pnpm --filter @arcward/web build`: `694` modules built (`721 ms`).

### Vitest (`@arcward/worldgen` `chromium-isolated`, `4/4 (13/13)` PASS in `4.35 s`)
- `src/terrain/perf.browser.test.ts`: **`heightAt = 0.749 us/call`** (`0.749 us norm`, runner `1.00`, budget `5 us`), `generateTile L0`: `great 0.825 ms`, `orbital 1.360 ms`, `small 0.578 ms`, `tuned 1.076 ms` (`budget 4 ms`).
- `src/models/perf.browser.test.ts`: **`modelSitesFor`**: `great 0.019 ms/tile`, `orbital 0.017 ms/tile`, `small 0.014 ms/tile`, `bishop 0.016 ms/tile` (`budget 1 ms`).
- `src/terrain/seam.browser.test.ts` (`9/9` PASS) & `src/terrain/worker.browser.test.ts` (`2/2` PASS).

