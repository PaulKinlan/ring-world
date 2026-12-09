# 2026-12-08 — Perf `#1087`: `@arcward/worldgen` plant placement budget (`< 2.0 ms/tile`)

- **Tool / Model:** `antigravity gemini-4-neon-xhigh`
- **Issue:** `#1087` (`Refs #1039`)
- **Branch:** `antigravity/perf-1087-worldgen-plants`
- **Scope:** Strictly `packages/worldgen/src/life/placement/**` + this log file.

## Problem

Real CPU budget for level-2 (`256 m`) tree placement (`PLANT_TILE_BUDGET_MS`) is **`2.0 ms/tile`**.
On `origin/main`, headless Chromium `perf.browser.test.ts` (`@arcward/perfkit` `measureBudget`, Apple Silicon `factor 1.00`) measured:

| Preset | Baseline (`origin/main`) | Budget | Status |
| --- | --- | --- | --- |
| `great` | `2.236 ms/tile` | `2.0 ms/tile` | Over budget (`+11.8%`) |
| `orbital` | `2.420 ms/tile` | `2.0 ms/tile` | Over budget (`+21.0%`) |
| `small` | `1.351 ms/tile` | `2.0 ms/tile` | Pass |
| `tuned` | `1.865 ms/tile` | `2.0 ms/tile` | Near limit (`93%`) |

Linux CI measured `3.3–6.5 ms/tile` across presets.

## Changes (WIP — Round 1)

1. **Active-Site Voronoi Tile Evaluator (`density.ts`, `place.ts`):**
   - `updateTileProvinceBounds` scans the `<= 4×4` Voronoi neighbourhood covering the padded `258 m × 258 m` tile (`+-1 m` border for central differences), prunes to exact `1..4` active Voronoi sites via triangle inequality in row-major order, and evaluates interior and border tiles with `evalActiveProvinceInto` (zero hashes per candidate).
2. **Tile-Hoisted Water CarveSet & Early Water/Seed Hoisting (`place.ts`, `density.ts`):**
   - Calls `gatherRegion` once per tile when `preCount > 0` and evaluates `carveInSet` instead of thrashing `carvePoint`'s 64 m cache in rank-sorted Pass 2.
   - Rejects submerged river/lake cells (`h < surfaceM`) immediately before computing `dhds`/`dhdu`.
   - Hoists invariant `baseCellHi`/`baseCellLo`/`placeSeedEff`/`cellSeedEff`/`acceptSeedEff` outside the 64×64 cell scan.
3. **Hand-Written WAT/WASM Shared-Cell Stencil Noise Kernel (`wasm/placement-noise.wat`, `placement-noise.wasm`, `bytes.ts`, `build.mjs`, `runtime.ts`):**
   - Strictly `<= 4,096 B` synchronous module (`4,048 B` in Round 1) with retained TypeScript fallback (`workerd`-safe).
   - Evaluates center `(builder, fbm, ridged)` and caches all 27 octave lattice slots so `s+-1` (`eval_dx_pair`) and `u+-1` (`eval_dy_pair`) reuse cached gradients and axis-invariant dot products whenever `fx`/`fy` matches center.

## Round 1 Measurements (Apple Silicon, Headless Chromium `perf.browser.test.ts`, `factor 1.00`)

| Preset | Baseline | Round 1 (WASM + Active Voronoi + Hoisted Carve) | Delta |
| --- | --- | --- | --- |
| `great` | `2.236 ms/tile` | `1.290 ms/tile` | `-42.3%` |
| `orbital` | `2.420 ms/tile` | `1.343 ms/tile` | `-44.5%` |
| `small` | `1.351 ms/tile` | `0.653 ms/tile` | `-51.7%` |
| `tuned` | `1.865 ms/tile` | `1.020 ms/tile` | `-45.3%` |

## Next (Round 2 — in progress on this branch)

- Shrink `placement-noise.wat` via shared `$fade` helper and add cross-candidate center-cell caching in `eval_series_center` (Pass 2 octave 0..5 reuse).
- Eliminate Pass 1 per-candidate `cover`/`clump` hash + JS->WASM boundary overhead via tile-cached cover/clump gradient grids.
- Add bit-exact WASM vs TS parity tests and WASM-vs-TS `measureBudget` comparison.
