# 2026-12-08 — worldgen-plants (#83)

Tool/model: Antigravity (`hydrogen-l-tf-xhigh`)
Issue: `#83` (`worldgen-plants`, M1.5 Wave 4)

## What was done

Implemented deterministic plant cover fields, per-species density functions, level-2 (`256 m`) tree placement, and worker job registration in `packages/worldgen/src/life/placement/`:

- `density.ts`:
  - `plantCover(ctx, ts0, s, u)`: continuous canopy cover `0..1` driven by province cover base and ring condition (`PROVINCE_COVER_BASE * conditionScale`), surface material factor (`grass` 1.0, `sand` 0.45, `rock` 0.25, `snow` 0.15, `water`/`foundation` 0), slope attenuation, altitude taper, shore moisture ramp, and a 3-octave low-frequency clearing/forest-edge `fbm2` noise field (`1,024 m` base period, exact wrapping period `tilesAround0 / 16`).
  - `speciesDensity(ctx, speciesIndex, ts0, s, u)`: trees per `m^2` combining `densityPerHa * 1e-4`, province weighting, `plantCover`, species slope (`dtan(slopeMaxDeg)` minus `1e-12` ULP guard) and altitude range edges, elevation-proxy `waterAffinity`, and per-species `clumping` 2-octave `fbm2` noise (`128 m` base period). Returns `0` for `groundcover` species.
  - Shared `getPlantContext(ctx)` cache (`WeakMap`), tile-level `computeTileProvinceBounds` / `updateTileProvinceBounds` (center + 4 corners with `64 * dr` Lipschitz slack), and 2-pass pre-terrain (`evalCellPreTerrain`) / terrain (`evalCellTerrainProb`) evaluators.
- `place.ts`:
  - `placePlants(ctx, key)`: places trees inside `64 x 64 = 4,096` jittered `4 m` cells (`[0.25, 3.75)` inside each cell guarantees `>= 0.5 m` separation across all cell, tile, and `ts = 0` wrap boundaries).
  - Quantises `(ds, du)` with `Math.fround` prior to terrain queries so `instances` positions match `heightAt`, `materialAt`, and `slope` checks bit-for-bit.
  - Handles 64-bit `cellS` split (`cellLo`, `cellHi`) so `great` rings (`~10^10` tiles0) do not alias `hash2`/`hash3` 32-bit lanes.
  - Runs Pass 1 (province + cover + clump, keeping `@arcward/noise`'s 4-slot seed cache resident) then Pass 2 (center `heightAt`, `dhds` slope bound before `dhdu`, same-cell `< 0.5 m` collision suppression keeping lower rank), sorts surviving candidates by 32-bit rank hash via non-allocating in-place quicksort/insertion sort, and truncates to `PLANT_TILE_CAP = 4,096`.
- `job.ts` & `packages/worldgen/src/index.ts`:
  - Exports `jobHandler` for `genPlants` (auto-discovered by `worker.ts`, transferring `[data.instances.buffer]`) and additive re-exports from `src/index.ts`.
- `contract.ts` (temporary):
  - Local mirror of `packages/core/src/plants.ts` constants and types while `#80` (`contract-plants` / PR `#308`) awaits final merge; will be deleted and replaced with direct `@arcward/core` imports as soon as `#80` lands on `main`.

## Verification & measurements

All checks run on commit prior to merging `#80`:
- `pnpm exec biome check --write packages/worldgen/src/life/placement/`: clean (12 files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed (`tsc --noEmit -p tsconfig.json`, 0 errors).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/worldgen test`: **21/21 test files, 53/53 tests passed** in `6.42s` (both `node` and `chromium-isolated`):
  - `density.test.ts` (4 tests): rim/water/foundation zeros, species altitude/material/slope limits, clearings vs forests, province transitions, `groundcover` returning 0.
  - `place.test.ts` (7 tests): determinism & `RangeError` on non-level-2 keys; invariants over 600 tiles (`small` + `wrecked`); neighbour-tile & `ts = 0` wrap `>= 0.5 m` separation; `1 km x 1 km` integrated `speciesDensity` vs placed count within `10%`; quadrant distribution across `25%`/`50%` rank prefixes; explicit `4,096`-tree cap & lowest-rank retention test.
  - `golden.test.ts` & `golden.browser.test.ts`: bit-for-bit identical `fingerprint64` hashes across 15 tiles (`wrap`, `forest`, `edge` × all 5 presets: `bishop`, `great`, `orbital`, `small`, `tuned`) in Node and Chromium.
  - `worker.browser.test.ts` (1 test): real Web Worker `JobPool` `genPlants` dispatch & byte-exact match against `placePlants`.
  - `perf.browser.test.ts` (Chromium `bestOf(5)` over 4 populated land tiles, real budget `2 ms/tile`, test threshold `10x = 20 ms`):
    - `great`: **1.785 ms/tile**
    - `orbital`: **0.871 ms/tile**
    - `small`: **0.555 ms/tile**
    - `tuned`: **1.535 ms/tile**

## Top-down 1 km x 1 km forest sample (`presets.tuned`, `plant-prefix`, tiles `ts = 2109..2112`, `tu = 5..8`)

Total placed trees: `824` (`O`/`o` = `mirror-willow` `225`, `C`/`c` = `crimson-dome` `246`, `E`/`e` = `ember-parasol` `353`; uppercase = `>= 2` trees in `16 m x 32 m` bin, lowercase = `1` tree, `.` = meadow/clearing, `~` = sea water):

```text
Ce..c..~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
e...e.~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
EOE.....~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
.eeC...~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~...........~~~~~~..~~~....
EoeC.......~~~~~~~~~~~~~~~~~~~~~~~~~~................e.cc.o....o
ocoocCCE.o......~~~~~~~~~~~~~~~~~~~........o....Eee.CC.OCe...c.o
CECOCe.EeEe.e.e.........~~~~~~~~....c......o...oe.OOEOc.EE.e..eC
EOCEEEEEEEE..oc.o.o......~~~.....ccc...C.C.....eoE.ee.C....C.o..
CECecCOcEEECO....O........~...e.co.......eeC.o.c.eoC...........~
.EC.cEc.cO.c.o...~~~~~~~~~~~~.......eC.eC..Eoccec...~~~~~~~~~~~~
CECEEEEC.o...~~~~~~~~~~~~~~.~~.....CE.eooOeC.e..Co.~~~~~~~~~~~~~
EOOEC.C.....~~~~~~~~~~~~~......o.e.c.eO..o.oeeCC...~~~~~~~~~~~~~
..eCccc.e..~~~~~~~.~~~~~.........eeeoEco.Cc.eEec....~~~~~~~~~~~~
ee........~~~~~...~~......o...o..c.e.e.eeco.EEECc...~~~~~~~~~~~~
E.eC.Oc.~~~~~.......~~~~......CcE.ecee.eec.oo.c...~~~~~~~~~~~~~~
C.Oo.....~~~~~......~~~.oco...OEEeCOCCe.Ece.c....~~~~~~~~~~~~~~~
...c......~~~.......o...EooECECCCCCCEe.Ceo.......~~~~~~~~~~~~~~~
Ec.......~~...o...oooo..EEOEEEEcEOE..COc.c.....~~~~~~~~~~~~~~~~~
........~~~...o...O.OO.oEOOeCEEEEOeCECEO.....~~~~~~~~~~~~~~~~~~~
.............oEoo..EoOcOCEOOEO.CCcoEEOeOcO.....~~~~~~~~~~~~~~~~~
..~~~...........E.O.cOOCCOCEOOE..ecEE.C.e.o.o..~~~~~~~~~~~~~~~~~
..~~~~...~~~...c..O.....oEEEcOEC.EE.e..o.o..~~~~~~~~~~~~~~~~~~~~
..~~~~~..~.~~~............cC...CcEo...~~~~~~~~~~~~~~~~~~~~~~~~~~
...~~~~..............~~..~~..o.ecoc.~~~~~~~~~~~~~~~~~~~~~~~~~~~~
...........co..c.....~~~~~~~.O......~~~~~~~~~~~~~~~~~~~~~~~~~~~~
.c...O..e..O.o...~~~~~~~~~~~.......~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
.....o.o......~~~~~~~~~~~~~~~.oo.~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
......o.......~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
...c..........~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
................~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
...............~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
..................~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
```
