# Session Log: `@arcward/worldgen` Pure-JS/TS & WASM Benchmark Suite (`#5637`)

**Date:** 2026-12-13  
**Issue:** `#5637` (`bench-worldgen-suite`)  
**Branch:** `antigravity/bench-5637-worldgen-suite`

## Summary of Changes

Implemented the complete `@arcward/worldgen` pure-JS/TS-first vs. WASM benchmark suite and wired `"bench": "vitest bench --run --project \"node (bench)\""` into `packages/worldgen/package.json`:

1. `packages/worldgen/src/terrain/terrain.bench.ts`:
   - Full `71`-WASM binary section, linear memory page, `memory.grow`, `v128` SIMD, and cold decode+compile+instantiate audit.
   - `ringContext` cold init (`1.46 ms`), `provinceBlendAt`, `heightAt`, `ground.sweepCapsule`, L0/L2/L4 `generateTile` (`generateTileTs` vs. `generateTile`), and non-default biome dispatch (`alpine-fjord-v1`, `oneill-banded-v1`).
2. `packages/worldgen/src/water/water.bench.ts`:
   - `water.waterAt`, `carvePoint` (same-block hit & seam-straddling), `gatherRegion` + `carveInSet`, cold `provinceCarve` (`carve-kernel` `96`-page lifecycle check), `carveTileGridWasm` vs. TS fallback, and `generateWaterNetworkForCarve` (`small` & `great` rings).
3. `packages/worldgen/src/features/features.bench.ts`:
   - Cold (`126.30 ms`) & warm `featuresNear`, `sectorFeatures` (`walk-base5` + `probe-waterfall` `230 B / 640 KiB` ROI), `caves` (`caveSampleIntoTs` vs. `caveSampleIntoWithWasm`, `queryNearbyCaveEntrances`), `climateInto`/`climateAt`, `weatherAt`/`sampleWeatherBand`, and `volume` (`sampleVolumeInto`, `baseDensityAt`).
4. `packages/worldgen/src/life/life.bench.ts`:
   - `placePlants` L2 (`pass2-batch` + `life-pass2-kernel`), `growTree`, pure-TS `groves` (`grovePlants` + `groveOverviewPatches`), `ecology` (`createEcologyGrid`, `stepEcologyCols`, `stepEcologyGrid`), pure-TS `journeys` (`migrationJourneys` + `herdAt`), `overview` (`generateOverview`, `cylinder-overview`, `applyOverviewPlants`, `applyInlandWater`), `hullSurfaceInto`, `telescopeView`+`telescopePatch`, and `transit` (`getTransitLayout` + `findTransitRoute`).

## Empirical Measurements (`pnpm --filter @arcward/worldgen bench` — `41.29 s`)

### 71-WASM Inventory Summary
- Total initial pages: `362` (`22.63 MiB/worker`), `38` unbounded (`maxPages === null`), `2` `v128` SIMD, total cold compile sum `1.85 ms`.
- Largest memory footprint: `water/carve/wasm/carve-kernel.wasm` (`96/512` pages = `6.00 MiB/worker`), `transit/wasm/transit-kernel.wasm` (`16/unb` = `1.00 MiB/worker`), `pass2-batch` (`pass2-prep-prov` `14`, `pass2-noise-dual` `13`, `pass2-noise-single` `13`), `plants-kernel.wasm` (`12/4096`).

### Pure-TS vs. WASM Decision Matrix (`vitest bench` mean latency)

| Subsystem / Kernel | Pure TS | WASM | Speedup | Budget / Note | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| `terrain/tile-L0(great)` | `71,184.9 us` | `476.5 us` | `149.39x` | `budget=4000 us` | `WAT_KEEP` |
| `terrain/tile-L2(great)` | `56,987.3 us` | `453.5 us` | `125.65x` | `budget=4000 us` | `WAT_KEEP` |
| `terrain/tile-L4(small)` | `46,401.2 us` | `374.9 us` | `123.79x` | `budget=4000 us` | `WAT_KEEP` |
| `overview/generate(512x32)` | `40,874.9 us` | `642.0 us` | `63.67x` | `budget=300000 us` | `WAT_KEEP` |
| `water/carveTileGrid-67x67` | `668.1 us` | `22.7 us` | `29.43x` | `tile-carve-6pg` | `WAT_KEEP` |
| `life/placePlants-L2` | `5,866.6 us` | `281.4 us` | `20.85x` | `pass2-batch+pass2` | `WAT_KEEP` |
| `terrain/heightAt` | `15.3 us` | `0.7 us` | `20.56x` | `budget=5 us` | `WAT_KEEP` |
| `hull/hullSurfaceInto` | `9.6 us` | `0.5 us` | `19.59x` | `hull-kernel` | `WAT_KEEP` |
| `water/waterAt` | `13.1 us` | `0.8 us` | `16.95x` | `budget=2 us` | `WAT_KEEP` |
| `weather/band-256x32` | `2,330.3 us` | `259.9 us` | `8.96x` | `weather-band` | `WAT_KEEP` |
| `ecology/stepCols` | `85.0 us` | `10.6 us` | `8.04x` | `step+migration` | `WAT_KEEP` |
| `climate/climateInto` | `1.4 us` | `0.2 us` | `7.02x` | `climate-1pg` | `WAT_KEEP` |
| `telescope/view+patch` | `47,509.7 us` | `6,793.3 us` | `6.99x` | `tel-base+compose` | `WAT_KEEP` |
| `water/network(small)` | `11,748.3 us` | `3,194.8 us` | `3.68x` | `budget=50000 us` | `WAT_KEEP` |
| `overview/applyPlants` | `1,116.6 us` | `402.9 us` | `2.77x` | `plants-kernel` | `WAT_KEEP` |
| `water/provinceCarve-cold` | `8,715.9 us` | `3,414.9 us` | `2.55x` | `carve-96pg` (`great=5.77 ms`) | `WAT_KEEP` |
| `volume/sampleVolumeInto` | `2.8 us` | `1.1 us` | `2.53x` | `volume-kernel` | `WAT_KEEP` |
| `life/growTree` | `617.2 us` | `252.2 us` | `2.45x` | `shapes-kernel` | `CONSOLIDATE_SHARED` |
| `caves/caveSampleInto` | `0.3 us` | `0.2 us` | `2.06x` | `caves-kernel(ts-default)` | `CONSOLIDATE_SHARED` |
| `overview/inlandWater` | `6.3 us` | `3.3 us` | `1.89x` | `inland-water` | `CONSOLIDATE_SHARED` |
| `ecology/createGrid` | `12,268.2 us` | `8,097.9 us` | `1.51x` | `init-kernel` | `CONSOLIDATE_SHARED` |
| `context/provinceBlendAt` | `0.8 us` | `0.4 us` | `2.11x` | `N_amort=85` | `JS_WINS_REVERT` |
| `transit/layout+route` | `5,552.6 us` | `5,169.2 us` | `1.07x` | `transit-5MiB` | `JS_WINS_REVERT` |
| `water/carvePoint(hit)` | `0.2 us` | `0.2 us` | `1.04x` | `carve-96pg` | `JS_WINS_REVERT` |
| `generators/alpine-fjord` | `414.0 us` | `407.5 us` | `1.02x` | `budget=4000 us` | `JS_WINS_REVERT` |
| `water/gather+carve64` | `11.9 us` | `11.9 us` | `1.00x` | `tile-carve-64` | `JS_WINS_REVERT` |
| `features/sectorFeatures` | `29,023.8 us` | `28,914.6 us` | `1.00x` | `230B/640KiB-probe` | `JS_WINS_REVERT` |
| `generators/oneill-banded` | `486.9 us` | `491.4 us` | `0.99x` | `budget=4000 us` | `JS_WINS_REVERT` |
| `overview/cylinder-band` | `105.8 us` | `113.6 us` | `0.93x` | `cyl-overview` | `JS_WINS_REVERT` |
| `features/featuresNear-warm` | `598.0 us` | `647.3 us` | `0.92x` | `cold=126.30 ms` | `JS_WINS_REVERT` |
| `terrain/ground.sweepCapsule` | `540.0 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |
| `groves/plants+overview` | `1.3 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |
| `caves/queryNearbyCaveEntrances` | `12.4 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |
| `journeys/migration` | `37,739.1 us` | `—` | `—` | pure-TS | `PURE_TS_ONLY` |

## Verification

- `pnpm --filter @arcward/worldgen exec biome check --write ...` & `pnpm --filter @arcward/worldgen typecheck`: passed.
- `pnpm --filter @arcward/worldgen bench`: `4/4` files (`9/9` test suites) passed in `41.29 s`.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: recorded on PR `#5637` comment.
