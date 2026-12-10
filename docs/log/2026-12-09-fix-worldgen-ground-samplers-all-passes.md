# 2026-12-09 — Wire Real `@arcward/worldgen` Terrain Samplers into All 38+ Remaining Render Passes & Exclude O'Neill Option B Windows in `HeroLandmarksPass`

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Refs:** `#3153` (follow-up to `#3205`, which grounded `HeroLandmarksPass` via `TerrainPass.sampleResidentHeight`)
- **Branch:** `antigravity/fix-worldgen-ground-samplers-all-passes`

## Problem
While `#3205` wired `TerrainPass.sampleResidentHeight` into `HeroLandmarksPass`, auditing `packages/render/src/*/pass.ts` on `origin/main` showed **38 other live render passes** (`rim-spires`, `habitat-lights`, `space-tethers`, `starship-docks`, `geothermal-plumes`, `meadow-butterflies`, `meadow-fireflies`, `river-dragonflies`, `river-rapids`, `canyon-swifts`, `valley-inversion`, `salt-mirage`, `sand-devils`, `dune-saltation`, `coastal-surf`, `water-caustics`, `glacier-calving`, `iceberg-drift`, `kelp-forest`, `lagoon-manta`, `ocean-dolphins`, `ocean-spouts`, `reef-shoals`, `sea-phosphor`, `sea-smoke`, `summit-alpenglow`, `volcanic-embers`, `alpine-spindrift`, `blossom-drift`, `canopy-mist`, `cliff-spray`, `diamond-dust`, `lenticular-caps`, `sun-glitter`, `sea-traffic`, `sky-flocks`, `sky-riders`, `wind-ribbons`) still defaulted to the toy sine-wave `syntheticHeightAt` test terrain in production. In addition, `HeroLandmarksPass` lacked pre-probe O'Neill Option B recessed glass window-strip exclusion (`bands: 6` / `bands: 3`) and did not prefer `ctx.ring ?? this.#ring`.

## Changes
1. **`apps/web/src/integration/worldgen-link.ts`**:
   - Added `createWorldgenHeightSampler()` exporting a polymorphic `WorldgenHeightSampler` compatible with both live render-pass signatures: 3-arg `(ring, absS, uM)` and 4-arg `(ring, ts0, sOffsetM, uM)`.
   - Uses a lazily cached single-slot lookup keyed by `(ring, ringKey(ring), generator)` (zero allocations on steady frames; zero overhead on bare `/` when no pass calls it; reset on `setRing`).
   - Normalises `(ts0, sOffsetM)` cleanly across tile seams and circumference wrap, dispatching `ring-v1` to zero-carve `baseHeightAt` (avoiding synchronous D8 province river-network stalls on the render worker) and all pluggable non-default world generators (`badlands-hoodoos-v1`, `volcanic-caldera-v1`, `oneill-banded-v1`, etc.) to `generator.heightAt`.
   - Wires both `setGroundSampler` and `setHeightSampler` in `onPasses(passes)` with `try/catch` isolation via `obs.error` while preserving `TerrainPass.sampleResidentHeight` on `HeroLandmarksPass` (`#3205`) whenever `TerrainPass` is mounted. Stays 100% Layer-3 pure.
2. **`packages/render/src/hero-landmarks/placement.ts`** & **`pass.ts`**:
   - Added `resolveOneillBandPairs(ring)` and `isOneillWindowStrip(ring, worldS, marginM = 32)` (normalizing even `6` and odd `3` bands -> 3L+3W with `1.5%` + `±32 m` plinth margin) to exclude O'Neill Option B recessed glass window strips before probing terrain.
   - Updated `HeroLandmarksPass.encode()` to prefer `ctx.ring ?? this.#ring`.
3. **Tests (`apps/web/src/integration/worldgen-link.test.ts`, `packages/render/src/hero-landmarks/pass.test.ts`)**:
   - Pinned `onPasses` wiring across both `setGroundSampler` and `setHeightSampler`, preservation of `TerrainPass.sampleResidentHeight` on `hero-landmarks`, exact `baseHeightAt` & `generator.heightAt` parity across `ring-v1`, `badlands-hoodoos-v1`, and `oneill-banded-v1`, negative/wrap tile-seam normalisation, and O'Neill Option B window-strip exclusion (`bands: 6` and `bands: 3`).

## Verification
- `node tools/check/src/cli.ts`: verified zero violations in changed files (`pr-quality-guards` checked explicitly).
- `./node_modules/.bin/biome check`: **5 files, 0 issues**
- `./node_modules/.bin/tsc --noEmit` (`packages/render`, `apps/web/tsconfig.json`, `apps/web/tsconfig.node.json`): **0 errors**
- `@arcward/render` Node Vitest (`src/hero-landmarks/pass.test.ts`, `src/frame/passes.test.ts`): **PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/hero-landmarks/pass.browser.test.ts`): **PASS (`0` GPU validation errors)**
- `@arcward/web` Node Vitest (`src/integration/worldgen-link.test.ts`, `src/skeleton/bundle-diet.test.ts`): **PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
- Live Chrome Apple Metal 3 visual verification (`1440×900 high`, inspected by eye, `0` errors, locked `60 fps` / `16.7 ms` across `/?flags=living-explore,sound-mixer&t=0.38`, `/r/amber-hollow?flags=hero-landmarks&t=0.38`, `/r/amber-hollow?gen=badlands-hoodoos-v1&flags=hero-landmarks&t=0.38`, and `/r/island-three?ends=caps&bands=6&gen=oneill-banded-v1&flags=hero-landmarks,oneill-cylinder&t=0.38`): **ZERO floating monuments, ZERO monuments on Option B glass strips**.
