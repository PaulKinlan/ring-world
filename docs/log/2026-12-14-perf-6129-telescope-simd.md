# 2026-12-14: perf(#6129) — Telescope Fixed-Width v128 SIMD, bulk terrace trig & zero-alloc strip views

- **Issue:** `#6129` (`perf(worldgen): accelerate telescope(view+patch) with Fixed-Width v128 SIMD / zero-alloc fast path (6.4 ms hotspot)`)
- **Author:** `[antigravity gemini-4-hydrogen]`
- **Branch:** `antigravity/perf-6129-telescope-simd`
- **Owned files:**
  - `packages/worldgen/src/telescope/wasm/telescope-base-kernel.wat` (+ rebuilt `telescope-base-kernel.wasm` / `bytes.ts`)
  - `packages/worldgen/src/telescope/wasm/telescope-compose-kernel.wat` (+ rebuilt `telescope-compose-kernel.wasm` / `bytes.ts`)
  - `packages/worldgen/src/telescope/wasm/runtime.ts`
  - `packages/worldgen/src/telescope/wasm/tables.ts`
  - `packages/worldgen/src/telescope/wasm/wasm.test.ts`
  - `packages/worldgen/src/telescope/patch.ts`
  - `docs/log/2026-12-14-perf-6129-telescope-simd.md`

## Baseline & Bottleneck Profiling (`origin/main@81ecefec2`)

- **WASM sizes:** `telescope-base-kernel.wasm = 3,657 B`, `telescope-compose-kernel.wasm = 1,859 B` (zero `v128` SIMD ops in either WAT module).
- **`pnpm --filter @arcward/tool-bench run bench:logic -- --filter life.bench`:**
  - `telescope(view+patch) pure-ts`: `p50 = 49.97 ms`, `p95 = 57.00 ms`, `IQR = [49.54, 50.68] ms`, `20/s`
  - `telescope(view+patch) wasm`: `p50 = 6.51 ms`, `p95 = 30.54 ms`, `IQR = [6.45, 6.63] ms`, `150/s` (`7.67x`)
- Identified bottlenecks:
  1. `telescope-base-kernel.wat` was 100% scalar in `$accumOctaves` and `$evalProvinceBlend`, limited to `8`-row strips (`33` JS->WASM strip batches for `258x258`), and re-evaluated local octaves `1..octaveEnd` twice on mixed terraced strips (`evalBaseStrip` + `finishTerracedRest`).
  2. `runtime.ts` crossed the JS<->WASM boundary up to `108,935` scalar `dsin` calls on terraced views instead of calling `@arcward/detmath`'s `dsinBatch`.
  3. `telescope-compose-kernel.wat` was 100% scalar for finite-difference slope gradients, bilinear province RGB offset blending, and clamping/packing; `runtime.ts` allocated per-strip `.subarray()` views across both kernels, and `patch.ts` `buildStatic` copied `scratchCloudOut` even though static patches discard cloud data until `fillCloud`.

## Changes Made (Strict 0-ULP IEEE-754 Parity)

1. **`packages/worldgen/src/telescope/wasm/telescope-base-kernel.wat` (`4,078 B <= 4,096 B`, 0 imports, Fixed-Width `v128` only):**
   - Vectorized `$accumOctaves` 2 columns at a time with `f64x2` and 4-lane `i32x4` `$hashY_4` over split `GX/GY` tables and pre-multiplied `gy * ty` / `gy * sy`, preserving exact per-lane IEEE-754 evaluation order (with safe padding at column `cols` for odd widths).
   - Eliminated duplicate `1..octaveEnd` noise re-evaluation on mixed/all-terraced strips via `clearMode = 2` (`BUF_TERRACED` masking in `$accumOctaves`) so `finishTerracedRest` runs only `$combineRange`.
   - Precomputed `COL_XP` once per strip, added single-cell Voronoi plateau fast path (`pCount = 1` skip when `d2Second >= d2Max`), and vectorized `PROV_D2` evaluation (`f64x2`).
   - Expanded static linear memory (`17` pages = `1,088 KiB`, `MAX_BASE_STRIP_ROWS = 32`, `MAX_TERR_ITEMS = 32,768`), reducing strip calls from `33 -> 9` on `258x258` (`17 -> 5` on `130x130`).
2. **`packages/worldgen/src/telescope/wasm/telescope-compose-kernel.wat` (`2,086 B <= 4,096 B`, 0 imports, Fixed-Width `v128` only):**
   - Vectorized `[dS, dU]` finite differences, bilinear `[R, G]` province offset blending, and exact `Math.round(clampUnit(v) * 255)` packing via `$pack2` (`f64x2` floor + half-up tie-break parity with `$packChannel` / JS `Math.round`) without Relaxed SIMD.
3. **`packages/worldgen/src/telescope/wasm/runtime.ts` & `packages/worldgen/src/telescope/patch.ts`:**
   - Replaced scalar `dsin` loops in `fillTelescopeBaseHeightsWasm` with reusable `terrSinArgs` / `terrSinOut` batches via `dsinBatch` (`terrCount >= 8`).
   - Added single-copy fast path when `allRowsValid === true` and pre-cached fixed output slice views (`subBaseH32_258`, `subBaseH32_130`, `subH4096`, `subH2048`, etc.) to eliminate hot-loop `.subarray()` wrapper allocations.
   - Made `ComposeTelescopeInput.outCloud` nullable and passed `outCloud: null` from `patch.ts` `buildStatic` (removing unused `scratchCloudOut`).
4. **`packages/worldgen/src/telescope/wasm/wasm.test.ts`:**
   - Added assertions that both `.wat` modules use Fixed-Width `f64x2.` instructions and contain zero `relaxed_` instructions, while passing all 0-ULP bit-exact checks.

## Verification & Measurements

- **WASM build check (`node packages/worldgen/src/telescope/wasm/build.ts --check`):**
  - `telescope-base-kernel.wasm: 4078 bytes (<= 4096, 0 imports)`
  - `telescope-compose-kernel.wasm: 2086 bytes (<= 4096, 0 imports)`
  - `OK: committed .wasm and bytes.ts match .wat`
- **Telescope 0-ULP + budget suite (`pnpm --filter @arcward/worldgen exec vitest run --project node src/telescope/`):**
  - `3 passed (3)` files, `23 passed (23)` tests (`2.32 s`), 0-ULP bit-exact parity across all presets, seams, terraced/ridged styles, and rims.
  - `tunedFarView`: `ts=61.77ms -> wasm=3.09ms (norm=2.86ms, 20.0x)` (baseline ~`4.36 ms`)
  - `great40M`: `1.09ms` (baseline ~`1.36 ms`)
  - `closeView`: `ts=41.80ms -> wasm=3.08ms (13.6x)` (baseline ~`4.26 ms`)
  - `patch500k`: `0.36ms` (baseline ~`0.55 ms`)
- **Bench scoreboard (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter life.bench`):**
  - Before (`origin/main@81ecefec2`): `telescope(view+patch) wasm p50 = 6.51 ms`, `p95 = 30.54 ms`, `IQR = [6.45, 6.63] ms`, `150/s` (`7.67x` vs pure-TS)
  - After: `telescope(view+patch) wasm p50 = 5.90 ms`, `p95 = 6.56 ms` (**`-78.5%` / `4.66x` tail reduction**), `IQR = [5.84, 5.94] ms`, `169/s` (`8.07x` vs pure-TS `47.62 ms`)
