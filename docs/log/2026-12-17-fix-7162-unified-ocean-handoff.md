# Fix #7162: Unified ocean shading and altitude-adaptive water handoff

## Goal

Eliminate the high-altitude ocean colour cliff, `14.0–16.1 km` Z-fighting strip, and `WATER_MAX_TILE_LEVEL = 6` horizontal tile cutoff reported on `gunor-fulha/ba-bil/-121.137,0.065?t=0.256&look=180.2,-21.3&class=small&terrainVersion=2` at `h = 5.8 km` dawn (`06:07`), following **Option A** in `docs/decisions/2026-12-17-unified-ocean-shading-and-altitude-handoff.md` (with **Option B**, a full camera-centered radial ocean clipmap rewrite, explicitly recorded in the same decision doc as a future fallback).

## Baseline diagnosis

- Captured live WebGPU A/B screenshots at `h = 5.8 km` (`flags=fly`, `flags=fly,no-render-water`, `flags=fly,no-render-clouds`):
  - Default frame reproduced pitch-black `WaterPass` ocean with cyan island halos, mottled Z-fighting strip across `y = 43.5%..49%`, and a sharp horizontal `L6/L7` cutoff against warm golden-tan `TerrainPass` ocean.
  - Disabling `WaterPass` (`no-render-water`) eliminated the cliff, mottled strip, and cutoff completely, confirming all three artifacts originate at the `WaterPass` / `TerrainPass` / `OverviewSkirtPass` handoff.
- Filed unassigned issue #7164 for the separate blocky mid-distance clouds visible in the same screenshot.

## Implementation

1. **Shared unified ocean reflectance module (`packages/render/src/water/ocean-surface.wgsl`, `ocean-surface.ts`)**:
   - Single `evaluateUnifiedOceanSurface(...)` evaluator shared across `WaterPass`, `TerrainPass` (including `terrain-clipmap`), and `OverviewSkirtPass`.
   - Samples the live baked octahedral `reflectionProbe` for both distance-broadened sky reflection and mip-4 hemisphere sky irradiance (`roughness = 0.95`), with an ordered finite clamp and calibrated analytic fallback when `ReflectionsPass` is absent or before its first bake (`probeRebuildCount === 0`).
   - Adds a 2-octave isotropic periodic value-noise wave normal (`oceanMacroWaveNormal`, zero texture fetches) with Nyquist-safe distance attenuation (`4.5–10.5 km` / `8.5–18 km`) so high-altitude dawn/noon ocean reflections stay organic without herringbone striping or moiré rings.
2. **Altitude-adaptive `WaterPass` handoff (`1,200–2,600 m` AGL)**:
   - `WaterPass` relaxes `flyFactor` bathymetry darkening (`cobaltTint`, `deepLuma`, `shallowShelf`, `fresnelAlt`) and converges deep water seamlessly into `evaluateUnifiedOceanSurface` ahead of both radial `farFade` and altitude fade (`1,200–2,600 m` AGL).
   - Above `2,600 m` AGL, `WaterPass` skips tile draws completely (0 draws, eliminating `L6/L7` tile truncation and high-altitude overdraw).
   - Ground/shoreline views (`<= 40 m` AGL) and low-to-mid flight bathymetry (`40–1,200 m` AGL, `< 2.8 km`) remain intact.
   - Distance-relaxes `evaluateMacroSwell` mip caps (`mipA`/`mipB`) and attenuates distant swell amplitude to remove multi-km aliasing.
3. **Disjoint zero-Z-fight handoff (`TerrainPass` + `terrain-clipmap` + `OverviewSkirtPass`)**:
   - Binds live `ReflectionsPass.probeView` (with 1x1 fallback and zero steady-state bind-group churn) to `TerrainPass` (`@group(0)` bindings 8 & 9) and `OverviewSkirtPass` (`@group(0)` bindings 5 & 6).
   - Radial separation: `WaterPass` completes radial alpha fade-out at `farStart + 0.55 * (farEnd - farStart)` (`15,155 m`), strictly ahead of `TerrainPass`'s `-10 m -> 0 m` seabed ramp (`1.09..1.15 * suppressBefore`, `15,260..16,100 m`).
   - Vertical separation: `TerrainPass` holds its suppressed ocean floor at `-10 m` while `WaterPass` fades across `1,200..2,600 m` AGL (rendering identical unified ocean radiance underneath), then lifts smoothly to exact `h = 0.0 m` over `2,600..3,200 m` AGL strictly after `WaterPass` reaches 0 draws.
   - M1 flat-water baselines (`suppressFlatWaterBeforeM === 0`) remain unchanged.

## Verification

- **Live WebGPU screenshots** (Playwright + Metal WebGPU, `1280x800`, 0 console/page errors) on `gunor-fulha/ba-bil/-121.137,0.065?class=small&terrainVersion=2`:
  - `h = 5.8 km` dawn (`t = 0.256`, `06:09`), with and without clouds: continuous golden sunrise ocean reflection from foreground islands to horizon; zero horizontal seam, zero Z-fighting strip, zero pitch-black void, zero cyan halos, zero wave striping.
  - `h = 5.8 km` midday (`t = 0.5`, `12:01`): seamless deep azure ocean across `TerrainPass` and `OverviewSkirtPass`.
  - `h = 1.8 km` dawn (`06:09`, mid-transition): smooth sun-glint path and continuous ocean across the `1,200–2,600 m` handoff.
  - `h = 600 m` dawn (`06:09`): low-flight turquoise coastal shallows and deep cobalt water intact with seamless horizon ocean.
  - `h = 25 km` orbit dawn: seamless ocean and reflected ring arch across the full ring width.
- **Unit & browser tests**:
  - `packages/render` Node suite (`src/water/`, `src/terrain/`, `src/horizon-skirt/`, `src/terrain-clipmap/`): 28/28 files, 239/239 tests passing (including new `src/water/ocean-surface.test.ts`).
  - Real WebGPU browser suites (`src/terrain/ocean-seam.browser.test.ts`, `src/horizon-skirt/pass.browser.test.ts`, `src/water/pass.browser.test.ts`): 16/16 tests passing (`[render-water/flying] warm frame CPU 0.038 ms`).
  - Full `pnpm check` receipt recorded on PR #7165 after final commit.
