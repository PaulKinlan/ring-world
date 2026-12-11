# Session Log: Scenery Sliding-Window Cell Cache & Barren/Warm Fast-Skips (`Refs #5009`)

- **Date:** 2026-12-11
- **Author / Tool:** `[antigravity]` (Antigravity `render-trees`)
- **Branch:** `antigravity/perf-5009-scenery-cell-cache-w2` (merged latest `origin/main` `e668cf291`)
- **Issue:** `Refs #5009`

## Summary

Wave 2 of `#5009` eliminates redundant cross-cell CPU terrain probing across `14` default-on scenery passes in `SCENERY_DEFAULT_FLAGS` (staying strictly disjoint from `PR #5153`, `PR #5169`, `PR #5154`, `PR #5146`, `PR #5083`, and `#4898`/`PR #5177`), plus barren/warm biome fast-skips for `blossom-drift` (`'no-woodland'`), `iceberg-drift` (`'no-icebergs'`), and `glacier-calving` (`'salt-flats-v1'`, `'badlands-hoodoos-v1'`). When the camera moves across a cell boundary (`+12 m/frame`), each pass previously re-probed its entire `(2R+1)^2` cell neighborhood from scratch even though ~`90–95%` of cells overlap the previous frame's grid.

## What Was Changed

1. **Shared local-origin sliding cell cache (`packages/render/src/frame/cell-cache.ts`, `cell-cache.test.ts`):**
   - Added `BoundedCellCache<T>` with wrap-safe local-origin packed keys (`SCENERY_LOCAL_STRIDE = 1_048_576`, `SCENERY_MAX_LOCAL_CELL_OFFSET = 262_144`, `SCENERY_ORIGIN_REBASE_OFFSET = 131_072`, default FIFO cap `SCENERY_DEFAULT_CELL_MAP_CAP = 4096`).
   - Avoids integer-key saturation on `1 AU` Great Rings (`totalCellsS ~ 3.9e10 >> 2^24`), handles `s = 0 / circumferenceM` seam wraparound bijectively, rebases only when moving `>= 131,072` cells, and invalidates automatically on ring/seed/geometry/generator/sampler/parameter scope changes.
2. **Wired `BoundedCellCache` into `14` `placement.ts` modules with `0`-ULP parity:**
   - `river-rapids/placement.ts`
   - `gorge-spraybows/placement.ts`
   - `glacier-calving/placement.ts` (plus `'salt-flats-v1'`, `'badlands-hoodoos-v1'` in `NON_GLACIAL_GENERATORS`)
   - `salt-mirage/placement.ts`
   - `langmuir-foam/placement.ts`
   - `brash-ice/placement.ts`
   - `sea-smoke/placement.ts`
   - `cliff-spray/placement.ts`
   - `sea-phosphor/placement.ts`
   - `iceberg-drift/placement.ts` (plus `ICEBERG_WARM_SKIP_GENERATORS` `'no-icebergs'` skip for desert/badlands/atoll/volcanic/cloud-forest biomes)
   - `blossom-drift/placement.ts` (plus `BLOSSOM_BARREN_GENERATORS` `'no-woodland'` skip with `0` probes on desert/salt/mesa/badlands/glacial/atoll/caldera biomes)
   - `water-caustics/placement.ts`
   - `volcanic-embers/placement.ts` (preserves distance-to-center cull before cache lookup/store)
   - `dune-saltation/placement.ts` (adds conservative cell-distance pre-cull `minOffS^2 + minOffU^2 > maxRange2` and lookup before per-cell hashes while preserving concentric fill order and distance checks)

## Measurements (Vite SSR Benchmark vs `origin/main` `e668cf291`, `N = 240` frames after `15` warmup)

Comparing identical `syntheticHeightAt` / `encode(ctx)` execution on pristine rings across all `52` default scenery passes (`opt14` = sum of the `14` optimized passes; `all52` = sum of all `52` default passes):

| Scenario | Before `opt14` / `all52` (`e668cf291`) | After `opt14` / `all52` | `opt14` Delta | Notable per-pass / biome changes |
| --- | --- | --- | --- | --- |
| `great-arch-dusk` fast-flight (`+12 m/f`) | `0.379 ms` / `0.633 ms` | `0.141 ms` / `0.413 ms` | **`-62.8%`** | `dune-saltation` `73.63 -> 23.68 us`, `river-rapids` `53.93 -> 13.47 us`, `water-caustics` `45.97 -> 12.39 us`, `gorge-spraybows` `44.43 -> 10.40 us` |
| `desert-noon` fast-flight (`+12 m/f`) | `0.254 ms` / `0.412 ms` | `0.091 ms` / `0.256 ms` | **`-64.2%`** | `iceberg-drift` `6.52 -> 0.34 us` (`-94.8%`), `salt-mirage` `45.49 -> 11.24 us`, `volcanic-embers` `34.97 -> 9.23 us`, `river-rapids` `47.29 -> 13.73 us` |
| `volcanic-dusk` fast-flight (`+12 m/f`) | `0.236 ms` / `0.648 ms` | `0.085 ms` / `0.238 ms` | **`-64.0%`** | `river-rapids` `47.51 -> 13.35 us`, `dune-saltation` `43.36 -> 13.73 us`, `water-caustics` `38.46 -> 10.88 us`, `langmuir-foam` `22.57 -> 7.61 us` |
| `alpine-fjord-v1` fast-flight (`+12 m/f`) | `0.272 ms` / `0.422 ms` | `0.075 ms` / `0.232 ms` | **`-72.4%`** | `river-rapids` `49.40 -> 11.15 us`, `glacier-calving` `46.79 -> 13.63 us`, `brash-ice` `26.98 -> 8.40 us`, `sea-smoke` `22.26 -> 7.49 us` |
| `coral-atoll-v1` steady (`+0.2 m/f`) | `0.014 ms` / `0.113 ms` | `0.012 ms` / `0.107 ms` | `-14.3%` | Zero steady-state regression (`optWb = 0.0`) |

## Verification

- Biome (`biome check --write` across `src/frame/cell-cache.test.ts` and modified files): **PASS (`0` issues)**.
- TypeScript (`pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`): **PASS (`0` errors)**.
- Node Vitest (`src/frame/cell-cache.test.ts` + all `14` modified `pass.test.ts` suites): **`15/15` files / `76/76` tests PASS (`1.50 s`)**, plus `--repeats 3` on `src/frame/cell-cache.test.ts` (`4/4` tests PASS, `0`-ULP cross-cell parity and `>75%` probe reduction verified across all `14` passes).
- Full off-GPU check (`pnpm check --browser=none`) run on final clean commit SHA prior to opening Draft PR.
