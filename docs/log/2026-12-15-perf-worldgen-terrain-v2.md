# 2026-12-15 — V2 Terrain Tile Generation Hill-Climbing (#6678)

- **Issue:** #6678 (`Refs #5376, #5374`)
- **Branch:** `antigravity/perf-worldgen-terrain-v2`
- **Owner:** `antigravity m4-bundle`
- **Scope:** `packages/worldgen/src/terrain/**` (+ `docs/log/2026-12-15-perf-worldgen-terrain-v2.md`)

## Baseline Measurements (`origin/main@8afc4a025`, Pure Node, 0 Chromium)

Measured via `pnpm --filter @arcward/worldgen bench` (`src/terrain/terrain.bench.ts`) and stage breakdown:

| Benchmark / Stage | Baseline Pure-TS | Baseline WASM | Notes |
|---|---:|---:|---|
| `v2-tile-L0(great)` `generateTile` | `17,357.5 us` | `475.9 us` | `fillTileBaseHeightsV2Wasm` = `~92%` of warm tile CPU |
| `v2-tile-L2(great)` `generateTile` | `16,637.7 us` | `430.4 us` | `fillTileBaseHeightsV2Wasm` = `~89%` |
| `v2-tile-L4(small)` `generateTile` | `15,560.6 us` | `432.1 us` | `fillTileBaseHeightsV2Wasm` = `~91%` |
| `terrain-v2-kernel.wasm` binary / memory | — | `4,096 B` / `14/14` pages (`896 KiB/worker`) | `0` imports, `0` Relaxed SIMD |

## Planned Optimizations

1. **Stage 0 (`ALGO_TS_FIRST`):** Exact triangle-inequality single-province bounding-box fast path + active-site compacted separable Voronoi blend + cell-cached warped octaves in `tile-base-v2-ts.ts` / `tile-base-v2-talus-ts.ts`.
2. **Design 70 Fixed-Width `v128` SIMD (`terrain-v2-kernel.wat` + `v2-runtime.ts`, `<= 4,096 B`, `0` imports, `0` Relaxed SIMD, `0-ULP` parity):**
   - Move province classification + exact bbox fast path + active-site separable blend to `v2-runtime.ts`, freeing ~940 B of WAT code budget and removing the 9-page `TERR_PACKED`/`TERR_W` residency overhead.
   - Upgrade `$accumOctaves71` to 2-column-wide `f64x2` SIMD (aligned 72-col stride), hoisted `smoothRidged` loop using `f64x2.sqrt`, `i32x4` 4-corner hashing, adjacent-column `(hx0, hx1)` deduplication, single-cell row fast path, and `prevY1I -> fyI` gradient reuse.
   - Vectorize warped octaves 0–1 (single-cell fast path + `f64x2` SIMD fade/dot/lerp/sqrt) and `f64 <-> f32` talus copy/pack.

## Verification

- Pending implementation, `0-ULP` parity tests, Design 70 amortized benchmarks, Stage-1 `--browser=none`, and Stage-2 full browser check.
