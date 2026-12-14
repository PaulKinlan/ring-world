# #6153 `perf(worldgen/telescope)`: Eliminate `16,900`-call `carveInSet` loop & trim node/scratch allocations

- **Issue:** #6153 (`Closes #6153`)
- **Branch:** `antigravity/perf-6153-telescope-fine-view-carve`
- **Status:** Implemented, 0-ULP verified, Stage 1 check pending

## Baseline Profile (`origin/main@7f6fd6cf7`, Node v25.3.0 / Apple M3 Max)

- `vitest bench src/life/life.bench.ts --run --project "node (bench)"`:
  - `telescope(view+patch) wasm`: `mean = 6.0559 ms` (`p75 = 6.0723 ms`, `p99 = 6.9571 ms`, `7.62x` vs `pure-ts` `46.1356 ms`)
- Vite SSR phase breakdown (`SMALL_SPEC`):
  - `farView24k_small`: `4.757 ms` (`fillTelescopeBaseHeightsWasm` `1.947 ms`, `composeTelescopeWasm` `0.820 ms`, `nodes289` `0.156 ms`)
  - `farPatch24k_small`: `1.228 ms`
  - `fineView4k_small` (`130x130`, `provinces=2`, `segs=[354, 714]`): **`5.918 ms`** total, of which **`16,900` JS `carveInSet` calls = `4.072 ms` (`69%`)**!
  - `fineView4k_amber`: **`4.743 ms`**
  - `finePatch4k_small`: **`1.915 ms`**

## Changes Implemented

1. **`packages/worldgen/src/telescope/view-carve.ts` & `packages/worldgen/src/telescope/view-carve-mask.ts` (`carveFineTelescopeBorder`)**:
   - Replaces the `16,900`-call per-texel JS `carveInSet` loop in `telescopeView` fine mode with a 3-phase exact border carver using pooled module-level typed scratch arrays (`MAX_FINE_W = 130`, zero per-call heap allocations or cross-ring retention):
     - **Phase 1 (Mask / Lake stencil):** Marks `scrMask = 1` across all active provinces before any gully subtraction runs (avoiding double-gully subtraction on multi-province overlaps), using coarse-cell / `FineCarveGrid` river segment bounding-box culling plus `lakeNear` / cross-block `FineCarveGrid` lake checks.
     - **Phase 2 (Fast Cell-Run Gullies):** For texels with `scrMask === 0`, evaluates pre-hoisted `gullyDir` + `ANY_LO_M`/`ANY_HI_M` early rejection and `gullyDepth` + `waterLevelM` sea threshold directly in `Float64Array` without invoking `carveInSet`.
     - **Phase 3 (Exact `carveInSet`):** Invokes exact `carveInSet` only on texels where `scrMask === 1`.
2. **`packages/worldgen/src/telescope/view.ts`**:
   - Wired `carveFineTelescopeBorder` in place of the `16,900`-call `carveInSet` nested loop.
   - Replaced per-call `weatherPos` object allocation with pooled module-level `viewWeatherPos` (output `heights`, `cover`, `water`, `cloud`, `albedo` remain distinct `ArrayBuffer`s for Worker `transfer`).
3. **`packages/worldgen/src/telescope/patch.ts`**:
   - Inlined `eachNode` loops in `buildStatic` and `fillCloud` (hoisting row-invariant `uNorm`, `weatherPos.u`, and `weatherPos.h` and zeroing `nodeOffsets` in a single slice `.fill(0)`), removing per-call closure allocations.
4. **`packages/worldgen/src/telescope/wasm/runtime.ts`**:
   - Replaced the inner `flatHeights` scalar copy loop in `composeTelescopeWasm` with `rt.inBorderH.set(flatHeights.subarray(srcRow, srcRow + N), dstRow)`.
5. **0-ULP Parity Tests (`packages/worldgen/src/telescope/telescope-view.test.ts`, `wasm/wasm.test.ts`)**:
   - Added bit-exact (`BigUint64Array` `Float64Array` height bits + `Uint8Array` water kind) comparison of `carveFineTelescopeBorder` vs per-texel `carveInSet` across `small`, `amber-hollow`, `bishop`, `orbital`, `tuned`, and `great` fine scales (`60 m`, `2,000 m`, `4,000 m`), `s = 0` wrap seam, and `±halfWidthM` rim boundaries.

## After Measurements (Node v25.3.0 / Apple M3 Max)

- Vite SSR (`40` runs after `8` warmups, same host):
  - `fineView4k_small`: **`5.918 ms -> 2.390 ms`** (`-59.6%`, `2.48x` faster)
  - `fineView4k_amber`: **`4.743 ms -> 2.811 ms`** (`-40.7%`, `1.69x` faster)
  - `fineView4k_bishop`: `2.135 ms`
  - `fineView4k_tuned`: `2.857 ms`
  - `farView24k_small`: `4.828 ms` (unchanged within run variance vs `4.757 ms`)
  - `farPatch24k_small`: **`1.228 ms -> 1.069 ms`** (`-12.9%`)
  - `finePatch4k_small`: **`1.915 ms -> 1.306 ms`** (`-31.8%`)
- `vitest run --project node src/telescope/`:
  - `24/24` passed across `telescope-view.test.ts`, `telescope-patch.test.ts`, `wasm/wasm.test.ts` (`closeView`: `2.86 ms`, `patch500k`: `0.38 ms`, `0-ULP` parity verified).
- `vitest bench src/life/life.bench.ts --run --project "node (bench)"` (`far-zoom` `24,000 m` path):
  - `telescope(view+patch) wasm`: `mean = 7.3518 ms`, `p75 = 6.7238 ms` (`7.97x` vs `pure-ts` `58.5925 ms`). Note `life.bench.ts` measures far-zoom `24,000 m` (`carveFineTelescopeBorder` is active on fine views <= `16 m/texel`, e.g. `4,000 m`).
