# #6130 `perf(worldgen)`: `provinceCarve(cold)` Fixed-Width `v128` SIMD & Setup Optimization

- **Issue:** #6130 (`Closes #6130`)
- **Branch:** `antigravity/perf-6130-province-carve-simd`
- **Status:** Stage 1 complete (ready for Part-1 off-GPU audit + `[chromium-slot]` request)

## Path / Ownership Resolution

- Issue `#6130` referenced `packages/worldgen/src/provinces/**`; per `@coordinator` (#15292), `packages/worldgen/src/water/carve/**` is owned by `#6130` (disjoint from `#6131` owning `water/network/**` & `water/wasm/**`), accelerating `provinceCarve` / `prepareProvince` / `carve-kernel.wat`.

## Changes Implemented (Strictly inside `packages/worldgen/src/water/carve/**`)

1. **Fixed-Width `v128` SIMD upgrades in `packages/worldgen/src/water/carve/wasm/carve-kernel.wat` (`2,431 B -> 3,889 B <= 4,096 B`, `0` Relaxed SIMD, `(memory 96 512)`):**
   - `prepTopoAndMainUp`: `v128.store` 4-cell initialization (`MAIN_UP = -1`, `INDEG = 0`), `i8x16.all_true(i8x16.ge_u(NET_DOWN, 8))` 16-cell skip in both `upLoop` and `seedLoop`, and skipping `NET_DOWN >= 8` cells in `QUEUE` (bit-exact `LEVEL_L` clamping with ~10x smaller topological queue).
   - `finalizeSegmentProps`: 2-segment `f64x2` geometry/valley/reach loop + 4-lane `i32x4` `$hash2X4` (`[h1_i, h2_i, h1_{i+1}, h2_{i+1}]`) via Fixed-Width `v128` SIMD (`f64x2.convert_low_i32x4_u`, bit-exact 0-ULP IEEE-754 parity) + scalar tail.
   - `buildBucketsPhase1`: `v128.store` 4-cell clear of `BUCKET_START`.
   - `buildLakeNear`: branchless 8-cell `i16x8` SIMD stencil (`i16x8.ne(..., -1)` -> `v128.and(..., 1)` -> `i8x16.narrow_i16x8_u` -> `i64.store`) + scalar edge/bottom-row tail.
   - `prepareCellMasksAndActive`: 16-cell `v128.any_true(NET_FLAGS)` zero-flags fast-skip filling `LAKE_INDEX = 0xffff` and `GULLY_DIR = 255`.
2. **Setup allocation trim in `packages/worldgen/src/water/carve/prepare.ts` (`710 <= 727` LOC allowlist) & `prepare-ts-fallback.ts` (`181` LOC):**
   - Replaced 25 separate `TypedArray` heap allocations (`22` `.slice()` + `3` lake arrays) in `buildWasmProvinceCarve` with a single 8-byte-aligned `ArrayBuffer` slab + bulk `.set(subarray)` copies (`1` allocation total).
   - Eliminated per-call `downIndex(net, c)` cross-module calls and repeated `d % nx` / `Math.floor(d / nx)` divisions in the active-cell loop, and fused `outCrossing` discovery into the initial crossings pass.
3. **Tests added in `packages/worldgen/src/water/carve/wasm/wasm.test.ts`:**
   - Bit-exact 0-ULP parity across non-aligned grid dimensions (`19x3`, `17x2`, `7x2`), odd/even segment tails, lake/sea bottom/right boundaries, and non-aliasing `ProvinceCarve` slabs across WASM disposal.

## Measurements (`Node v25.3.0 / Apple M3 Max`)

- **WASM Binary & Compile Cost:**
  - `node packages/worldgen/src/water/carve/wasm/build.ts --check`: `carve-kernel.wasm = 3,889 B` (`<= 4,096 B`, `0` imports, `0` Relaxed SIMD).
  - Synchronous `new WebAssembly.Module` + `WebAssembly.Instance` (20-run mean): **`0.0383 ms`**.
- **`vitest bench src/water/water.bench.ts --run --project "node (bench)"`:**
  - Baseline (`origin/main@05d03182c`): `provinceCarve(cold) wasm` mean **`4.1707 ms`** (`p75 = 3.7917 ms`, `p99 = 15.9641 ms`, `max = 17.6646 ms`, `2.32x` vs TS, `CONSOLIDATE_SHARED`); `waterNetwork(small) wasm` mean `3.1627 ms` (carve delta `1.0080 ms`).
  - After: `provinceCarve(cold) wasm` mean **`2.9972 ms`** (`p75 = 3.0278 ms`, `p99 = 3.9257 ms`, `max = 4.0841 ms`, **`2.69x` vs TS, `WAT_KEEP`**); `waterNetwork(small) wasm` mean `2.7843 ms` (**carve delta `0.2129 ms`, `4.73x` reduction; `p99` `-75.4%` (`4.07x`)**).
- **`wasm.test.ts` `prepareProvince` `measureBudget`:**
  - `106x106`: `0.081 ms -> 0.047 ms` (`14.06x` vs TS)
  - `small(173x121)`: `0.193 ms -> 0.100 ms` (`13.74x` vs TS)

## Verification

- `vitest run --project node` on all 8 `water/carve/` + `water/wasm.test.ts` suites: `8/8` files, `35/35` tests passed.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: pending final run below.
