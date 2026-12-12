# telescopeView & telescopePatch zero-import WAT/WASM kernels (`Closes #5268`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/perf-5268-telescope-wasm`
- **Issue:** `#5268`

## Before measurements (`origin/main@c6b9f852f`, Apple M4 Pro, Node `v25.3.0`)

- `telescope-patch.test.ts` (`budget 6 ms`, `@arcward/perfkit` normalised): `small 2000 m = 6.22 ms` (over 6 ms budget), `orbital 150 m = 4.61 ms`, `great 2000 m = 4.24 ms`, `tuned 500000 m = 3.98 ms`, `great 40000000 m = 3.29 ms`. Uncached single calls: `small 2k = 13.79 ms`, `great 40M = 18.63 ms`, `tuned 500k = 19.02 ms`.
- `telescopeView` (live Arch Telescope path from `#5263`, warmed median / min across 5 runs after 3 warmups):
  - `tuned far 500k` (`256×256`): `21.74 ms` median (`20.54 ms` min; `25.09–101.36 ms` initial)
  - `amber far 900k` (`256×256`): `16.02 ms` median (`15.86 ms` min; `24.05 ms` initial)
  - `great far 40M` (`256×256`): `14.10 ms` median (`14.08 ms` min; `73.31 ms` initial)
  - `amber close 4k` (`128×128` carved): `15.46 ms` median (`15.21 ms` min; `86.99 ms` initial; `evalBase(16.9k) = 9.65 ms` + `carvePoint(16.9k) = 10.71 ms`)
  - `small close 2k` (`128×128` carved): `15.96 ms` median (`15.72 ms` min; `105.49 ms` initial; `evalBase(16.9k) = 7.07 ms` + `carvePoint(16.9k) = 31.31 ms`)

## Plan

Implementing inside `packages/worldgen/src/telescope/`:
1. Zero-import `<= 4,096 B` WAT/WASM kernels in `packages/worldgen/src/telescope/wasm/`:
   - `telescope-base-kernel.wat`: L1/L2-resident strip-batched uncarved `ring-v1` base height grid (`W <= 258`) with `0-ULP` parity.
   - `telescope-compose-kernel.wat`: L1/L2-resident 16-row strip pixel synthesis (`classifyMaterialAtSnowLine`, cover, 3-channel bilinear province RGB offset blend, `albedo` RGBA8, `cloud`, `minH`/`maxH`) for both `telescopeView` and `telescopePatch`.
2. Close-in carved path optimization using region-scoped `gatherRegion` + `carveInSet` + batched base heights.
3. Full `0-ULP` parity tests, pure-TS fallback tests, WASM budget tests (`<= 4,096 B`, zero imports), and before/after `measureBudget` benchmarks.
