# #6130 `perf(worldgen)`: `provinceCarve(cold)` Fixed-Width `v128` SIMD & Setup Optimization

- **Issue:** #6130 (`Closes #6130`)
- **Branch:** `antigravity/perf-6130-province-carve-simd`
- **Status:** In progress (Draft PR lock + baseline profile)

## Path / Ownership Clarification

- Issue `#6130` referenced `packages/worldgen/src/provinces/**`; in this codebase, `provinceCarve` (`water/provinceCarve-cold` in `packages/worldgen/src/water/water.bench.ts`) lives under `packages/worldgen/src/water/carve/**` and delegates `~84%` of its cold runtime to `generateWaterNetworkForCarve` under `packages/worldgen/src/water/network/**` (`flood-kernel.wat`) and `packages/worldgen/src/water/wasm/**` (`water-ground-kernel.wat`).

## Baseline Profile (`origin/main@05d03182c`, Node v25.3.0 / Apple M3 Max)

- `vitest bench src/water/water.bench.ts --run --project "node (bench)"`:
  - `provinceCarve(cold) wasm`: mean **`4.1707 ms`** (`p75 = 3.7917 ms`, `p99 = 15.9641 ms`) vs `pure-ts` `9.6768 ms` (`2.32x`)
  - `waterNetwork(small) wasm`: mean **`3.1627 ms`** (`p75 = 3.1668 ms`, `p99 = 4.8794 ms`) vs `pure-ts` `11.6023 ms` (`3.67x`)
- Vite SSR phase breakdown on `SMALL_SPEC` (`nx=173, ny=173, n=29,929, inCells=5,611, segs=546, bucketItems=1,770, lakes=5`):
  - `provinceCarve(cold)` total: **`2.771 ms`**
    - `generateWaterNetworkForCarve`: **`2.332 ms`** (`84%`)
      - `buildTree`: **`1.776 ms`** (`fillProvinceMaskWasm` `0.384 ms`, `fillWaterBaseGridWasm` `0.402 ms`, `applyRouteNoiseWasm` `0.107 ms`, `solvePriorityFloodWasm` `0.565 ms`, `accumulateDischargeWasm` `0.038 ms`, `saturateDischarge` `0.024 ms`)
      - `finishTree(b, true)`: **`0.453 ms`** (`finishLakes` `0.277 ms`, `channelShape` loop `0.145 ms`)
    - `prepareProvince`: **`0.361–0.418 ms`** (`15%`, `prepTopo+masks` `0.152 ms`, `finalize+buckets+lakeNear` `0.070 ms`, JS setup + typed-array copies `~0.14 ms`)
- Existing WASM binary sizes (all `0` `v128` SIMD instructions at baseline):
  - `packages/worldgen/src/water/carve/wasm/carve-kernel.wasm`: `2,431 B` (`<= 4,096 B`)
  - `packages/worldgen/src/water/network/wasm/flood-kernel.wasm`: `3,324 B` (`<= 4,096 B`)
  - `packages/worldgen/src/water/wasm/water-ground-kernel.wasm`: `3,803 B` (`<= 4,096 B`)
