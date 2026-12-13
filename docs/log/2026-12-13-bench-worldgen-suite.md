# Session Log: `@arcward/worldgen` Pure-JS/TS & WASM Benchmark Suite (`#5637`)

**Date:** 2026-12-13  
**Issue:** `#5637` (`bench-worldgen-suite`)  
**Branch:** `antigravity/bench-5637-worldgen-suite`

## Summary of Changes

Implemented the complete `@arcward/worldgen` pure-JS/TS-first vs. WASM benchmark suite and wired `"bench": "vitest bench --run --project \"node (bench)\""` into `packages/worldgen/package.json`:

1. `packages/worldgen/src/terrain/terrain.bench.ts`:
   - Full `71`-WASM binary section, linear memory page, `memory.grow`, `v128` SIMD, and cold decode+compile+instantiate audit.
   - `ringContext` cold init (`1.44 ms`), `provinceBlendAt`, `heightAt`, `ground.sweepCapsule`, L0/L2/L4 `generateTile` (`generateTileTs` vs. `generateTile`), and non-default biome dispatch (`alpine-fjord-v1` + `oneill-banded-v1` with `registerAllWorldGenerators()` & `cylinderPresets.islandThreeBanded`).
2. `packages/worldgen/src/water/water.bench.ts`:
   - `water.waterAt`, `carvePoint` (same-block hit & seam-straddling), `gatherRegion` + `carveInSet`, cold `provinceCarve` (`carve-kernel` `96`-page lifecycle check), `carveTileGridWasm` vs. TS fallback, and `generateWaterNetworkForCarve` (`small` & `great` rings).
3. `packages/worldgen/src/features/features.bench.ts`:
   - Real-province `collectBlockWaterfalls` (`probe-waterfall-kernel` `230 B / 640 KiB` ROI), cold (`124.65 ms`) & warm `featuresNear`, `sectorFeatures` (`walk-base5` + `probe-waterfall`), `caves` (`caveSampleIntoTs` vs. `caveSampleIntoWithWasm`, `queryNearbyCaveEntrances`), `climateInto`/`climateAt`, `weatherAt`/`sampleWeatherBand`, and `volume` (`sampleVolumeInto`, `baseDensityAt`).
4. `packages/worldgen/src/life/life.bench.ts`:
   - `placePlants` L2 (`pass2-batch` + `life-pass2-kernel`), `growTree`, pure-TS `groves` (`grovePlants` + `groveOverviewPatches`), `ecology` (`createEcologyGrid`, `stepEcologyCols`, `stepEcologyGrid`), pure-TS `journeys` (`migrationJourneys` + `herdAt`), `overview` (`generateOverview`, `cylinder-overview` on `cylinderPresets.islandThreeBanded`, `applyOverviewPlants`, `applyInlandWater`), `hullSurfaceInto`, `telescopeView`+`telescopePatch`, and isolated `transit` (`findTransitRoute` on `orbital` `974x5`).

## Empirical Measurements (`pnpm --filter @arcward/worldgen bench` — `50.74 s`)

### 71-WASM Inventory Summary
- Total initial pages: `362` (`22.63 MiB/worker`), `38` unbounded (`maxPages === null`), `2` `v128` SIMD, total cold compile sum `2.08 ms`.
- Largest memory footprint: `water/carve/wasm/carve-kernel.wasm` (`96/512` pages = `6.00 MiB/worker`), `transit/wasm/transit-kernel.wasm` (`16/unb` = `1.00 MiB/worker`), `pass2-batch` (`pass2-prep-prov` `14`, `pass2-noise-dual` `13`, `pass2-noise-single` `13`), `plants-kernel.wasm` (`12/4096`).

### Pure-TS vs. WASM Decision Matrix (`vitest bench` mean latency)

| Subsystem / Kernel | Pure TS | WASM | Speedup | Budget / Note | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| `generators/alpine-fjord` | `56,121.3 us` | `299.5 us` | `187.40x` | `budget=4000 us` | `WAT_KEEP` |
| `generators/oneill-banded` | `55,724.2 us` | `315.5 us` | `176.60x` | `budget=4000 us` | `WAT_KEEP` |
| `terrain/tile-L0(great)` | `68,656.1 us` | `479.5 us` | `143.19x` | `budget=4000 us` | `WAT_KEEP` |
| `terrain/tile-L2(great)` | `57,039.0 us` | `459.7 us` | `124.09x` | `budget=4000 us` | `WAT_KEEP` |
| `terrain/tile-L4(small)` | `45,553.2 us` | `367.2 us` | `124.04x` | `budget=4000 us` | `WAT_KEEP` |
| `overview/generate(512x32)` | `44,463.1 us` | `641.3 us` | `69.34x` | `budget=300000 us` | `WAT_KEEP` |
| `overview/cylinder-band` | `7,759.9 us` | `114.3 us` | `67.88x` | `cyl-overview` | `WAT_KEEP` |
| `water/carveTileGrid-67x67` | `642.9 us` | `21.3 us` | `30.20x` | `tile-carve-6pg` | `WAT_KEEP` |
| `life/placePlants-L2` | `6,024.9 us` | `258.8 us` | `23.28x` | `pass2-batch+pass2` | `WAT_KEEP` |
| `terrain/heightAt` | `15.3 us` | `0.7 us` | `22.13x` | `budget=5 us` | `WAT_KEEP` |
| `hull/hullSurfaceInto` | `9.1 us` | `0.5 us` | `16.74x` | `hull-kernel` | `WAT_KEEP` |
| `water/waterAt` | `11.8 us` | `0.7 us` | `15.91x` | `budget=2 us` | `WAT_KEEP` |
| `overview/applyPlants` | `897.9 us` | `98.7 us` | `9.10x` | `plants-kernel` | `WAT_KEEP` |
| `ecology/stepCols` | `85.0 us` | `10.4 us` | `8.20x` | `step+migration` | `WAT_KEEP` |
| `transit/route(orbital)` | `1,613.8 us` | `211.7 us` | `7.62x` | `transit-5MiB` | `WAT_KEEP` |
| `climate/climateInto` | `1.5 us` | `0.2 us` | `7.21x` | `climate-1pg` | `WAT_KEEP` |
| `weather/band-256x32` | `2,076.7 us` | `291.6 us` | `7.12x` | `weather-band` | `WAT_KEEP` |
| `telescope/view+patch` | `44,600.6 us` | `6,624.9 us` | `6.73x` | `tel-base+compose` | `WAT_KEEP` |
| `water/network(small)` | `11,932.2 us` | `2,828.5 us` | `4.22x` | `budget=50000 us` | `WAT_KEEP` |
| `water/provinceCarve-cold` | `10,389.6 us` | `3,502.7 us` | `2.97x` | `carve-96pg` (`great=4.89 ms`) | `WAT_KEEP` |
| `volume/sampleVolumeInto` | `3.1 us` | `1.1 us` | `2.85x` | `volume-kernel` | `WAT_KEEP` |
| `life/growTree` | `605.3 us` | `233.0 us` | `2.60x` | `shapes-kernel` | `WAT_KEEP` |
| `caves/caveSampleInto` | `0.3 us` | `0.2 us` | `1.57x` | `caves-kernel(ts-default)` | `CONSOLIDATE_SHARED` |
| `ecology/createGrid` | `12,318.9 us` | `8,216.1 us` | `1.50x` | `init-kernel` | `CONSOLIDATE_SHARED` |
| `context/provinceBlendAt` | `1.1 us` | `0.4 us` | `2.94x` | `N_amort=38` | `JS_WINS_REVERT` |
| `overview/inlandWater` | `4.1 us` | `3.2 us` | `1.28x` | `inland-water` | `JS_WINS_REVERT` |
| `water/carvePoint(hit)` | `0.2 us` | `0.2 us` | `1.00x` | `carve-96pg` | `JS_WINS_REVERT` |
| `water/gather+carve64` | `11.0 us` | `11.0 us` | `1.00x` | `tile-carve-64` | `JS_WINS_REVERT` |
| `features/sectorFeatures` | `28,494.8 us` | `30,337.6 us` | `0.94x` | `230B/640KiB-probe` | `JS_WINS_REVERT` |
| `features/featuresNear-warm` | `547.7 us` | `610.3 us` | `0.90x` | `cold=124.65 ms` | `JS_WINS_REVERT` |
| `features/probeWaterfall` | `2.5 us` | `2.8 us` | `0.89x` | `230B/640KiB-probe` | `JS_WINS_REVERT` |
| `terrain/ground.sweepCapsule` | `536.5 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |
| `groves/plants+overview` | `1.3 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |
| `caves/queryNearbyCaveEntrances` | `11.2 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |
| `journeys/migration` | `37,846.2 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |

## Verification

- `pnpm --filter @arcward/worldgen exec biome check --write ...` & `pnpm --filter @arcward/worldgen typecheck`: passed.
- `pnpm --filter @arcward/worldgen bench`: `4/4` files (`9/9` test suites) passed in `50.74 s`.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: recorded on PR `#5739` (`#5637`) commit comment.
