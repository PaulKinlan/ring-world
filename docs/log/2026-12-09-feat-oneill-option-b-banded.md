# 2026-12-09 — `#2219` PR 4A: O'Neill Option B Banded World Generator (`oneill-banded-v1`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-oneill-option-b-banded`
- **Issue:** Refs `#2219` (O'Neill Cylinders Option B — PR 4A)

## Summary
Implemented Option B classic Island Three banded cylinder generation (`oneill-banded-v1`) and shared strip-phase contract aligned with `packages/core/src/ring-spec.ts:126` (`bands = 6`: 3 alternating 60° land strips + 3 alternating 60° transparent window strips), World Lab (`#2433`), and Option B Renderer PR 4B:

1. **`packages/ringspec/src/presets.ts` & `packages/ringspec/src/cylinder.test.ts`:**
   - Added `cylinderPresets.islandThreeBanded` (`ringClass: 'bishop'`, `ends: 'caps'`, `bands: 6`, `generator: 'oneill-banded-v1'`, `C = 20,480 m = 5 × 4,096 m`, `widthM: 32_000`, `gravityG: 1`, `light: 'artificial'`, `oceanFraction: 0.25`).
   - Kept `normaliseBands` and `specProblems` strict on even `bands >= 2` per `packages/core/src/ring-spec.ts:126`.
2. **`packages/worldgen/src/generators/oneill-banded-v1.ts` (registered in `registry.ts`, exported in `public.ts`):**
   - Pure deterministic `@arcward/detmath` + `@arcward/noise` implementation (`0` `Math.sin/cos/exp/pow`, zero `import.meta.glob`, identical across Node, Chromium, and Cloudflare `workerd`).
   - Exact shared strip-phase helpers for PR 4B renderer:
     - `DEFAULT_BANDED_STRIPS = 6`, `DEFAULT_BANDED_PAIRS = 3`, `BAND_MULLION_HALF_PHASE = 0.025`.
     - `resolveCylinderBandPairs(spec)`: strictly dormant (`0`) on open rings (`ends !== 'caps'`) and Option A cylinders (`bands <= 1`); maps even strip counts `bands >= 2` -> `bands / 2` pairs (`6 -> 3`) and defensively supports odd pair counts `>= 3`.
     - `stripPhaseAt(C, sAbsM, bandPairs)`: `f = floorMod(sAbsM, C) / C`, `p = floorMod(f * bandPairs, 1)` in `[0, 1)` (`p < 0.5` Land, `p >= 0.5` Window).
     - `isWindowStrip(spec, sAbsM)` & `sampleWindowBand(spec, sAbsM)` returning `{ active, bands, bandPairs, phase, isWindow, stripIndex, edgeDistancePhase, windowMask }`.
   - **Land strips (`p < 0.5`):** pastoral cylinder terrain with meandering axial stream along strip center (`p ~= 0.25`), smooth end-cap foothills (`|uNorm| > 0.84`), and beveled cliff/retaining-wall shoulders cleanly tying land boundaries down to the structural mullion sill (`2.5 m`).
   - **Window strips (`p >= 0.5`):** recessed structural glazing deck (`-8.0 m`, `foundation` material, `water: false`), raised boundary mullions (`2.5 m`), and central longitudinal spine rib (`p = 0.75`).
   - Seam-free `generateTile`, `generateOverview`, and `groundFor` capsule sweep across `s = 0 / C` wrap.
3. **`packages/worldgen/src/generators/oneill-banded-v1.test.ts`:**
   - Verifies registry resolution, strict open-ring & Option A dormancy, all 6 alternating 60° strips + `s ± C` periodicity + exact `0 / 1/6 / 2/6 / 3/6 / 4/6 / 5/6` boundaries, glazing deck & retaining-wall heights/materials, `tileLast col 65 === tileZero col 1` wrap equality, overview & capsule sweep, and `measureBudget` L0 tile timing.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS** (`14/14` repo checks including `layers`, `determinism`, `perf-now`, `exports`).
- `biome check`: **PASS** (`10` files, `0` errors/warnings).
- `tsc --noEmit`: **PASS** (`packages/ringspec` & `packages/worldgen`).
- `@arcward/ringspec` Vitest (Node + live `workerd.test.ts`): **5/5 files, 35/35 tests PASS**.
- `@arcward/worldgen` Vitest (Node full suite): **70 passed | 1 skipped (71) files, 406 passed | 1 skipped (407) tests PASS**.
- `oneill-banded-v1` L0 tile `measureBudget` (Node, `rounds: 3, warmups: 1`): **`15.03 ms`** normalised (`runnerFactor = 1.00`, well under `40 ms` CI 10x cap).
