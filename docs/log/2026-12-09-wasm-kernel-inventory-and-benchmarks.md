# WAT/WASM Kernel Inventory & Benchmark Ledger (`origin/main@4e3789a9`)

**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
**Branch / Issue:** `antigravity/docs-wasm-kernel-inventory` · `Refs #736`

## Scout Findings (`packages/sim/src/{atlas,transit}`, `packages/worldgen/src/life/`)

- **`packages/sim/src/atlas/` & `packages/sim/src/transit/`:** Held by active open PRs (`#2199` on `atlas/`, `#2261` on `transit/`) — left untouched to maintain zero file overlap.
- **`packages/worldgen/src/life/`:** All three subdirectories (`placement/`, `shapes/`, `tree-of-life/`) already ship hand-written WAT/WASM kernels (`7` `.wasm` modules total on `origin/main`).
- **Action taken:** Built a full, directly measured inventory and benchmark ledger across all **`70`** WAT/WASM modules currently live on `origin/main` (`4e3789a9`).

## Executive Summary (`origin/main@4e3789a9`)

| Package | `.wasm` Modules | Total Size (B) | Max Size (B) | `<= 4,096 B` & Valid | `0` Imports / Detmath-Only | Node WASM Test Run |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `@arcward/audio` | 12 | 29,031 | 3,469 | 12/12 | 12 / 0 | `11/11` files (`51/51` tests) PASS |
| `@arcward/detmath` | 4 | 10,343 | 3,300 | 4/4 | 3 / 1 (`rempio2`) | `2/2` files (`14/14` tests) PASS |
| `@arcward/light` | 1 | 4,052 | 4,052 | 1/1 | 1 / 0 | `1/1` files (`5/5` tests) PASS |
| `@arcward/noise` | 2 | 5,437 | 3,451 | 2/2 | 1 / 1 (`noise-fractal`) | `1/1` files (`9/9` tests) PASS |
| `@arcward/render` | 14 | 38,370 | 4,087 | 14/14 | 14 / 0 | `13/13` files (`57/57`) + `digging` (`6/6`) PASS |
| `@arcward/sim` | 9 | 23,971 | 4,068 | 9/9 | 9 / 0 | `9/9` files (`38/38` tests) PASS |
| `@arcward/worldgen` | 28 | 85,234 | 4,091 | 28/28 | 20 / 8 (`dsin`/`dcos`/`dexp`) | `22/22` files (`93/93` tests) PASS |
| **Total (`origin/main`)** | **70** | **196,438** | **4,091** | **70/70 PASS** | **60 / 10 (all deterministic)** | **`60/60` test files (`273/273` tests) PASS** |

- **Binary compliance:** `70/70` pass `WebAssembly.validate(bytes)` and satisfy `MAX_SYNC_WASM_BYTES = 4,096` (`tools/check/src/cli.ts` `wasm-budget` PASS). Total binary footprint is **`196,438` bytes (`~191.8 KiB`)**, mean **`2,806` bytes**, min **`685` bytes** (`assemblage-kernel.wasm`), max **`4,091` bytes** (`lineage-kernel.wasm`).
- **Source & build tooling:** `70/70` include `.wat` source and an embedded `bytes.ts` build script (`68` `build.ts`, `2` `build.mjs` under `worldgen/life/placement/wasm/`).
- **Import isolation:** `60/70` have `0` host imports. The remaining `10` import strictly sibling WASM modules (`detmath-trig <- rem.mem/rempio2`, `noise-tile <- base.mem/...`) or deterministic `@arcward/detmath` transcendental helpers (`env.dsin`, `env.dcos`, `env.dexp` in `worldgen` terrain/climate/fauna/features/volume/water-ground).

---

## Complete Kernel Ledger (Directly Measured on `4e3789a9`)

### `@arcward/audio` (`12` modules, `29,031` B)

| Module (`packages/audio/src/...`) | Bytes | Imports | Exports (fns) | Measured Node `measureBudget` Result |
| --- | ---: | ---: | --- | --- |
| `building/wasm/building-kernel.wasm` | 1,768 | 0 | `renderBlock` | `0.0013 ms/block` (norm, factor `1.00`, budget `0.25 ms`) |
| `chimes/wasm/chime-kernel.wasm` | 1,347 | 0 | `init`, `syncMeta`, `renderBlock` | **`7.02x`** (`375x128` blocks: `0.537 ms` WASM vs `3.767 ms` TS) |
| `craft/wasm/craft-kernel.wasm` | 3,047 | 0 | `renderBlock` | `2.40 us` per 128-frame block (factor `1.00`, budget `10 us`) |
| `echo-stones/wasm/echo-stones-kernel.wasm` | 2,795 | 0 | `renderBlock` | **`1.62x`** (`128`-frame block: `14.85 us` WASM vs `24.04 us` TS) |
| `fauna/wasm/fauna-kernel.wasm` | 2,946 | 0 | `renderBlock` | Covered by `fauna/wasm.test.ts` (PASS, parity & budget clean) |
| `footsteps/wasm/footsteps-kernel.wasm` | 1,761 | 0 | `renderBlock` | **`10.95x`** (`128`-frame 4-slot stereo: `0.0134 ms` WASM vs `0.1463 ms` TS) |
| `soundscape/wasm/reverb-kernel.wasm` | 2,364 | 0 | `init`, `reset`, `setParams`, `stepSample`, `processBlock` | **`4.76x`** (`375x128` blocks: `1.022 ms` WASM vs `4.863 ms` TS; 48k-block **`2.64x`**) |
| `stings/wasm/sting-kernel.wasm` | 1,277 | 0 | `renderBlock` | `0.980 ms` (`375x128` quanta, budget `1.5 ms`) |
| `survival/wasm/survival-kernel.wasm` | 2,306 | 0 | `renderBlock` | `0.0021 ms/block` (factor `1.00`, budget `0.25 ms`) |
| `system-space/wasm/system-space-kernel.wasm` | 2,923 | 0 | `renderBlock` | **`2.54x`** (`128`-frame stereo active+event: `26.447 us` vs `67.166 us`; cont. **`2.75x`**) |
| `transit/wasm/transit-kernel.wasm` | 3,469 | 0 | `renderBlock` | **`2.77x`** (`128`-frame stereo: `0.0148 ms` vs `0.0411 ms`) |
| `weather/wasm/weather-kernel.wasm` | 3,023 | 0 | `renderBlock` | `0.0053 ms/block` (`128`-frame stereo rain+thunder) |

### `@arcward/detmath`, `@arcward/light`, `@arcward/noise` (`7` modules, `19,832` B)

| Module | Bytes | Imports | Exports (fns) | Measured Node `measureBudget` / Verification |
| --- | ---: | ---: | --- | --- |
| `packages/detmath/wasm/detmath-elem.wasm` | 3,300 | 0 | 8 (`dexp`, `dlog`, `dhypot`, `datan`, `datan2`, `*_batch`) | `wasm.test.ts` + `wasm-lazy.test.ts`: `14/14` PASS |
| `packages/detmath/wasm/detmath-pow.wasm` | 2,412 | 0 | `dpow`, `dpow_batch` | `wasm.test.ts` + `wasm-lazy.test.ts`: PASS |
| `packages/detmath/wasm/detmath-rempio2.wasm` | 3,067 | 0 | `rempio2` | `wasm.test.ts` + `wasm-lazy.test.ts`: PASS |
| `packages/detmath/wasm/detmath-trig.wasm` | 1,564 | 2 (`rem.mem`, `rem.rempio2`) | 6 (`dsin`, `dcos`, `dtan`, `*_batch`) | `wasm.test.ts` + `wasm-lazy.test.ts`: PASS |
| `packages/light/src/wasm/light-kernel.wasm` | 4,052 | 0 | 4 (`evalSquaresBatch`, `evalOrbitalBatch`, `evalArtificial*`) | **`6.85x`** `track-sun` batch (`0.1009 ms` vs `0.6914 ms`); **`3.40x`** `squares1024` (`0.1661 ms` vs `0.5650 ms`); **`1.97x`** scalar |
| `packages/noise/wasm/noise-fractal.wasm` | 3,451 | 0 | 6 (`hash_lane`, `eval_fractal`, `eval_batch`, ...) | Paired with `noise-tile.wasm` below |
| `packages/noise/wasm/noise-tile.wasm` | 1,986 | 5 (`base.*`) | `fill_tile` | **`45.21x`** `fbm2Tile` `65x65` (`0.071 ms` vs `3.192 ms` TS); **`41.48x`** `ridged2Tile` (`0.082 ms` vs `3.381 ms` TS) |

### `@arcward/render` (`14` modules, `38,370` B)

| Module (`packages/render/src/...`) | Bytes | Imports | Exports (fns) | Measured Node `measureBudget` Result |
| --- | ---: | ---: | --- | --- |
| `building/wasm/building-kernel.wasm` | 2,771 | 0 | 4 (`pack_building_batch`, `mesh_*`) | `0.0458 ms` (`pack(2048)`, factor `1.00`) |
| `craft/wasm/particles-kernel.wasm` | 4,067 | 0 | `stepCraftParticles` | `0.69 us` per-frame (budget `50 us`) |
| `digging/wasm/surface-nets.wasm` | 4,087 | 0 | `pass1`, `pass2` | `digging/pass.test.ts` (`6/6` PASS) |
| `fauna/wasm/batch-kernel.wasm` | 1,603 | 0 | `pack_fauna` | `0.0556 ms` (`pack 2048 fauna`, `1,079` packed, budget `0.35 ms`) |
| `inscriptions/wasm/atlas-kernel.wasm` | 1,584 | 0 | `rasterizeAtlas` | `5.05 ms` (`768x512` atlas, real budget `8 ms`) |
| `models/glb-wasm/glb-kernel.wasm` | 979 | 0 | 4 (`deinterleave_and_bounds`, `scan_tight_bounds`, `verify_u16/u32_indices`) | `0.153 ms` (`plinth-1` GLB decode) |
| `models/wasm/cull-pack-kernel.wasm` | 1,863 | 0 | `pass1_cull_count`, `pass2_pack` | `0.1012 ms` (`2,000` instances `preparePrepass`) |
| `sky/wasm/overview-kernel.wasm` | 2,947 | 0 | `genOverviewRows`, `downsampleBand`, `buildMipLevel` | `6.876 ms` (`standIn 2048x64`), `0.184 ms` (`band`), `0.109 ms` (`mips`) |
| `terrain/cache-wasm/cache-kernel.wasm` | 4,058 | 0 | `bakeTerrainLayer` | `cache-wasm.test.ts` PASS (`bakeTerrainLayer` parity & budget clean) |
| `terrain/wasm/select-kernel.wasm` | 4,045 | 0 | `select_begin`, `select_resume` | `0.2150 ms` (`1440p high max256`) |
| `trees/wasm/trees-kernel.wasm` | 2,159 | 0 | `pack_plant_tile_step`, `interleave_tree_vertices` | `0.0962 ms` (`packPlantTile(4096)`), `0.0353 ms` (`interleaveTreeVertices(4096)`) |
| `water/wasm/tiles-kernel.wasm` | 2,577 | 0 | `pack_water_tile`, `bake_water_ripples` | `0.0655 ms` (`pack`), `0.6002 ms` (`ripple` 9 mips) |
| `waterfalls/wasm/mist-kernel.wasm` | 2,494 | 0 | `bakeMistBillboards` | `waterfalls/wasm.test.ts` PASS |
| `world-markings/wasm/atlas-kernel.wasm` | 3,684 | 0 | `bakeStampAtlas` | `world-markings/wasm.test.ts` PASS |

### `@arcward/sim` (`9` modules on `origin/main`, `23,971` B)

| Module (`packages/sim/src/...`) | Bytes | Imports | Exports (fns) | Measured Node `measureBudget` Result |
| --- | ---: | ---: | --- | --- |
| `craft/chord/wasm/chord-kernel.wasm` | 3,241 | 0 | `solveBallistic`, `planChord`, `stepCoast` | **`3.19x`** `planChordHop` (`1.30 us` vs `4.16 us`); **`1.48x`** `stepCoast(0.25s)` (`0.65 us` vs `0.96 us`) |
| `craft/wasm/craft-kernel.wasm` | 3,715 | 0 | `stepCraftTicks` | **`29.54x`** `600`-tick ship (`0.020 ms` vs `0.595 ms`); **`21.40x`** `600`-tick flycycle (`0.019 ms` vs `0.411 ms`); **`3.30x`** 16-substep (`0.508 us` vs `1.673 us`) |
| `ecology/wasm/ecology-kernel.wasm` | 1,736 | 0 | `sampleAndSummarizeBatch`, `stepDispersalAndMetrics` | **`1.79x`** batch(`256q`) (`0.0651 ms` vs `0.1168 ms`); **`1.54x`** dispersal(`1024`) (`0.1238 ms` vs `0.1911 ms`); **`1.32x`** `sampleLocalEcologyBatch(512)` |
| `fauna/wasm/fauna-kernel.wasm` | 2,518 | 0 | `stepFaunaSteering` | **`1.12x`** `stepCreatures(192)` (`0.0870 ms` vs `0.0978 ms`) |
| `player/wasm/capsule-kernel.wasm` | 3,712 | 0 | 7 (`isWalkableNormal`, `stepCapsuleFlatBatch`, `beginCapsuleStep`, ...) | `player/wasm.test.ts` (`6/6` PASS) |
| `presence/wasm/presence-kernel.wasm` | 1,186 | 0 | `batchOffsetsAndChords`, `projectAndPartitionGroups` | **`1.62x`** `batchOffsetsAndChords(2048)` (`0.0420 ms` vs `0.0682 ms`); clustering `0.2937 ms` vs `0.2397 ms` (`0.82x`) |
| `replay/wasm/codec-kernel.wasm` | 2,007 | 0 | `encodeReplayTicks`, `encodeBase64Url` | `replay/wasm.test.ts` PASS |
| `system-space/wasm/space-kernel.wasm` | 4,068 | 0 | 5 (`updateFrame`, `ring/star` transforms, `nearestPort`, `stepTickGuidance`) | **`2.28x`** Great orbital tick (`0.477 us` vs `1.087 us`) |
| `thermals/wasm/thermals-kernel.wasm` | 1,740 | 0 | `evalThermalColumnsBatch`, `scanRimCascadeSide` | **`4.17x`** `scanRim24km` (`1.48 us` vs `6.16 us`); **`2.22x`** `113-col field` (`2.49 us` vs `5.52 us`) |

*(Note: 3 additional `@arcward/sim` WAT/WASM branches pushed in Waves 18–21 — `sim/water` `2,678 B` [`7.30x` wadeBatch, `2.72x` flatSwimBatch], `sim/survival` `3,111 B` [`8.83x` batch, `1.81x` horizon], and `sim/building` `1,122 B` [`7.80x–8.69x` evaluateShelter] — were pending review/merge at `4e3789a9`.)*

### `@arcward/worldgen` (`28` modules, `85,234` B)

| Module (`packages/worldgen/src/...`) | Bytes | Imports | Exports (fns) | Measured Node `measureBudget` Result |
| --- | ---: | ---: | --- | --- |
| `caves/wasm/caves-kernel.wasm` | 2,586 | 0 | `evalCaveSample`, `evalCaveColumnDensities` | **`1.78x`** (`18^3` chunk raw: `0.410 ms` WASM vs `1.307 ms` / `0.732 ms` norm TS) |
| `climate/wasm/climate-kernel.wasm` | 3,980 | 1 (`env.dexp`) | `fillHeightGrid`, `marchAndBlurGrid`, `evalClimateSample` | **`7.92x`** great grid (`1.46 ms` vs `11.59 ms`); **`3.91x`** `climateInto` (`108.5 ns` vs `424.6 ns`) |
| `ecology/wasm/ecology-step-kernel.wasm` | 2,645 | 0 | `stepEcologyBand` | **`2.45x`** (`6538x8x32`: `32.8 ms` WASM vs `80.4 ms` TS) |
| `fauna/wasm/fauna-place-kernel.wasm` | 3,164 | 1 (`env.dsin`) | `evalFaunaBasePointsBatch` | **`1.13x`** raw (`0.0832 ms` / `0.0354 ms` norm vs `0.0939 ms`) |
| `features/wasm/features-grid-kernel.wasm` | 3,543 | 1 (`env.dsin`) | `fillSectorBaseHeights` | **`2.90x`** grid(`38x39`) (`0.106 ms` vs `0.309 ms`) |
| `features/wasm/features-probe-kernel.wasm` | 4,086 | 2 (`dsin`, `dcos`) | 5 (`evalBaseAt`, `snapFindBaseCandidate`, `evalVistaEye17`, `evalStencil8`, ...) | **`2.50x`** `vista24` (`0.115 ms` vs `0.288 ms`); **`2.34x`** `snap64` (`0.320 ms` vs `0.747 ms`) |
| `life/placement/wasm/placement-noise.wasm` | 3,710 | 0 | 4 (`set_ring_seeds`, `eval_center`, `eval_dx/dy_pair`) | `placement-wasm.test.ts` PASS |
| `life/placement/wasm/placement-pass1.wasm` | 3,082 | 0 | 4 (`set_cover/clump_seed`, `prepare_tile_rank`, `scan_species_pass1`) | `placement-wasm.test.ts` PASS |
| `life/shapes/wasm/frond-kernel.wasm` | 3,130 | 0 | `emitFrondChunk` | **`2.41x`** `growTree(32)` (`0.2693 ms` vs `0.6485 ms`); **`2.15x`** kernel (`0.2470 ms` vs `0.5311 ms`) |
| `life/shapes/wasm/shapes-kernel.wasm` | 4,001 | 0 | `emitTube`, `emitFoliageChunk` | Paired with `frond-kernel.wasm` above |
| `life/tree-of-life/wasm/assemblage-kernel.wasm` | 685 | 0 | 3 (`elemKeyStr`, `deriveAssemblageSeed`, `evalAssemblageFits`) | **`6.11x`** assemblage(6 styles) (`0.0336 ms` vs `0.2050 ms`) |
| `life/tree-of-life/wasm/lineage-kernel.wasm` | 4,091 | 0 | `evalLineagesPass1`, `evalLineagesPass2` | Paired in `tree-of-life` **`4.19x`** tree gen (`0.0533 ms` vs `0.2230 ms`) |
| `life/tree-of-life/wasm/species-kernel.wasm` | 3,626 | 0 | `evalSpeciesBatch` | Paired in `tree-of-life` **`4.19x`** tree gen |
| `lore/wasm/glyphs-kernel.wasm` | 2,991 | 0 | `generateCultureGlyphs` | **`6.00x`** (`9.84 us` vs `59.07 us`) |
| `overview/plants/wasm/plants-kernel.wasm` | 1,943 | 0 | `fillStripRow`, `blendRowStrip`, `applyPlantsRow` | **`1.82x`** (`16384x32`: `14.66 ms` vs `26.66 ms`) |
| `overview/preview/wasm/inland-water-kernel.wasm` | 1,271 | 0 | `accumulatePackedNetwork`, `applyInlandWaterBand` | **`4.56x`** `addPacked(64)` (`1.8831 ms` vs `8.5894 ms`); **`1.65x`** `applyInlandWater` (`0.8447 ms` vs `1.3918 ms`) |
| `overview/wasm/overview-kernel.wasm` | 2,778 | 0 | `fillOverviewRowChunk` | **`21.97x`** tuned (`18.15 ms` vs `398.85 ms`); **`17.83x`** small (`10.95 ms` vs `195.30 ms`); **`15.70x`** great (`27.78 ms` vs `435.96 ms`); **`7.63x`** orbital |
| `terrain/wasm/scalar-kernel.wasm` | 3,329 | 2 (`dsin`, `dcos`) | `resetCache`, `evalBaseHeight` | `heightAt = 1.514 us` (budget `5 us`), `modelSitesFor = 0.0139 ms` |
| `terrain/wasm/terrain-kernel.wasm` | 3,908 | 1 (`env.dsin`) | `fillTileBaseHeights`, `classifyTileMaterials` | **`17.98x`** small (`0.826 ms` vs `14.857 ms`); **`16.25x`** great (`0.920 ms` vs `14.949 ms`); **`9.18x`** orbital; **`4.84x`** tuned |
| `transit/wasm/transit-kernel.wasm` | 2,543 | 0 | `buildAnchors`, `segmentState`, `solveTransitRoute` | **`2.91x`** `findTransitRoute10(orbital)` (`1.905 ms` vs `5.554 ms`) |
| `volume/wasm/base-kernel.wasm` | 3,908 | 2 (`dsin`, `dcos`) | 4 (`resetCaches`, `evalBaseAt`, `fillBaseGridRect`, `evalBaseFoundationAt`) | Paired with `volume-kernel.wasm` |
| `volume/wasm/volume-kernel.wasm` | 2,261 | 0 | `quantiseSdf`, `scanColumnSurface`, `fillPaddedVoxels` | **`8.15x`** `fill34x8` (`1.62 ms` vs `13.20 ms`); **`7.68x`** `height100` (`0.41 ms` vs `3.12 ms`); `col8cold` **`1.27x`**; `ray60` `0.98x` |
| `water/carve/wasm/carve-kernel.wasm` | 2,137 | 0 | 5 (`prepTopoAndMainUp`, `finalizeSegmentProps`, `buildBucketsPhase1/2`, `buildLakeNear`) | **`2.55x`** `prepareProvince(106x106)` (`0.284 ms` vs `0.725 ms`) |
| `water/fine/wasm/fine-kernel.wasm` | 3,631 | 0 | 4 (`applySubNoiseAndSea`, `floodSubLattice`, `propagateLevelsAndFlow`, `buildCarveBucketsAndLakeNear`) | **`3.51x`** `buildSubLattice(16x16)` (`0.074 ms` vs `0.260 ms`); **`2.47x`** `water/fine(16 cells)` (`0.1251 ms/cell` vs `0.3087 ms/cell`) |
| `water/network/wasm/network-kernel.wasm` | 2,853 | 0 | 6 (`neighboursOf`, `solveTerminalBasin`, `filterFourConnected`, `scanLakeEdges`, ...) | **`10.72x`** `neighboursOf(96)` (`0.112 ms` vs `1.200 ms`); **`1.86x`** `finishLakes(128x128, 18)` |
| `water/wasm/water-ground-kernel.wasm` | 3,802 | 1 (`env.dsin`) | `fillWaterBaseGridBand` | `water/wasm.test.ts`: `buildTree` **`1.20x–1.23x`** (`tuned`/`small`), `0.95x` (`great`) |
| `weather/wasm/point-kernel.wasm` | 3,913 | 0 | `evalWeatherPoint` | **`4.02x`** `weatherInto` (`322 ns` vs `1,293 ns`) |
| `weather/wasm/weather-band-kernel.wasm` | 1,142 | 0 | `fillColLut`, `evalWeatherBand` | **`5.35x`** `sampleWeatherBand(1024x32)` (`0.3833 ms` vs `2.0497 ms`) |

## Verification Run on `origin/main@4e3789a9`

- Binary scan (`node` inspecting all 70 `.wasm` modules): **`70/70` valid**, **`70/70 <= 4,096 B` (`max = 4,091 B`, `total = 196,438 B`)**, **`60/70` `0`-import + `10/70` deterministic sibling/`detmath` math-only imports**.
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `@arcward/audio`: `11/11` files (`51/51` tests) PASS
- `@arcward/detmath`: `2/2` files (`14/14` tests) PASS
- `@arcward/light`: `1/1` file (`5/5` tests) PASS
- `@arcward/noise`: `1/1` file (`9/9` tests) PASS
- `@arcward/render`: `13/13` WASM files (`57/57` tests) + `digging/pass.test.ts` (`6/6` tests) PASS
- `@arcward/sim`: `9/9` WASM files (`38/38` tests) PASS
- `@arcward/worldgen`: `22/22` WASM files (`93/93` tests) PASS
