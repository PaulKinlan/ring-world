# Unified ocean shading and altitude-adaptive water handoff (Option A), with Option B fallback note

- **Date:** 2026-12-17
- **Status:** accepted
- **Decided by:** Paul
- **Issue:** #7162

## Context

Viewing oceans from high flight altitude (for example `h = 5.8 km` at dawn on `gunor-fulha/ba-bil/-121.137,0.065?t=0.256&look=180.2,-21.3&class=small&terrainVersion=2`) exposed four stacked defects:

1. **Three disconnected ocean shaders:** `WaterPass` sampled the live octahedral `reflectionProbe` (`SkyViewLUT`) while darkening deep ocean via `cobaltTint * 0.56`, reducing Fresnel by `0.78`, and boosting shallow shelves; `TerrainPass` and `OverviewSkirtPass` ignored `reflectionProbe` and each used a separate hardcoded fake-sky gradient plus bright diffuse flat water.
2. **Straight tile-grid cutoff:** `WATER_MAX_TILE_LEVEL = 6` dropped level 7+ wet tiles while `WaterPass` stayed active at `h = 5.8 km`, creating a ruler-straight horizontal cliff across the sea.
3. **Z-fighting overlap band (`14.0–16.1 km`):** `TerrainPass` ramped its suppressed ocean floor from `-10 m` back to `0.0 m` over the exact same distance band where `WaterPass` faded out at `h = 0.0 m ± wave`.
4. **High-altitude swell aliasing:** `evaluateMacroSwell` clamped `mipA <= 3.0` and `mipB <= 2.8` with boosted amplitude even at multi-kilometre distance.

## Decision: Option A (Unified Ocean Shading + Altitude-Adaptive Handoff)

Adopt **Option A** now as the clean, low-risk fix across `packages/render`:

1. **Single shared ocean shading model (`ocean-surface.wgsl`) with live `reflectionProbe`:**
   - Bind `ReflectionsPass`'s octahedral `reflectionProbe` into `TerrainPass` (and `terrain-clipmap`) and `OverviewSkirtPass` with a 1x1 fallback when `ReflectionsPass` is absent.
   - Share a single calibrated deep-ocean scatter, live probe sky irradiance (`roughness = 0.95`), distance-broadened probe sky reflection, Schlick Fresnel, GGX sun glint, and gentle distance-filtered analytic macro-swell shimmer across `WaterPass`, `TerrainPass`, and `OverviewSkirtPass`.
   - Keep M1 flat-water baselines (`suppressFlatWaterBeforeM === 0`) and standalone tests without `ReflectionsPass` working via the calibrated analytic fallback.
2. **Altitude-adaptive `WaterPass` handoff (`1,200–2,600 m` AGL):**
   - Ground and shoreline views (`<= 40 m` AGL) remain unchanged (refraction, caustics, SSR, shoreline foam, capillary ripples, diving).
   - Low/mid flight (`40–1,200 m` AGL) retains multi-scale swells and shallow-turquoise to deep-cobalt coastal bathymetry, smoothly relaxing into the unified ocean shader as distance approaches the handoff boundary.
   - Across `1,200–2,600 m` AGL, `WaterPass` converges to the unified ocean surface and fades alpha `1 -> 0` while `TerrainPass` holds its suppressed ocean floor at `-10 m` and renders the identical unified ocean radiance underneath (zero Z-fighting, zero colour shift).
   - At `>= 2,600 m` AGL, `WaterPass` skips tile draws completely (eliminating `L6/L7` tile truncation and saving CPU/GPU work), and `TerrainPass` lifts its ocean floor from `-10 m` to `0.0 m` over `2,600–3,200 m` AGL for exact high-altitude coastlines.
3. **Disjoint radial handoff (zero Z-fighting):**
   - Separate `WaterPass`'s radial alpha fade-out from `TerrainPass`'s `-10 m -> 0.0 m` seabed ramp so `WaterPass` reaches zero alpha while `TerrainPass` is still cleanly suppressed at `-10 m`, and `TerrainPass` completes its lift to `0.0 m` by `suppressBefore * 1.15`.
4. **Distance-filtered high-altitude swell mips:**
   - Relax `evaluateMacroSwell` mip caps smoothly with distance and attenuate distant swell amplitude so far water stays calm and alias-free.

## Recorded Alternative for Potential Future Rewrite: Option B (Infinite Camera-Centered Radial Ocean Clipmap)

Paul explicitly asked to keep **Option B** documented in case ocean draw-distance or wave-horizon fidelity eventually warrants a full ocean architecture rewrite:

- **Core concept:** Replace the tile-based ocean mesh in `WaterPass` with a **camera-centered radial / polar clipmap mesh** (matching how `OverviewSkirtPass` spans `inner -> 280 km` on the curved ring cylinder, projected continuously out to the horizon without any `L6/L7` tile-level cutoff).
- **Shoreline & depth sourcing:** Sample shoreline masks, shallow depths, and river beds from resident terrain/water tiles near the camera (`0..~8 km`) and seamlessly fall back to the curved `OverviewData` water mask (`0..280 km`) beyond resident tile coverage.
- **Wave spectrum:** Use continuous world-space analytical/FFT/cascade wave octaves whose mip/cutoff smoothly tracks projected pixel footprint all the way from `1 m` to `280 km`, removing the `WaterPass` / `TerrainPass` / `OverviewSkirtPass` ocean handoff seams altogether.
- **When to revisit Option B:** If Option A's altitude handoff still exhibits visible shoreline/river handoff limits at intermediate altitudes (`1–3 km`), or if we want animated 3D ocean swells/wakes visible continuously from `0 m` to `100+ km` without switching passes.
- **Trade-offs:** Larger rewrite across `packages/render/src/water`, `terrain`, `horizon-skirt`, `reflections` (SSR/prepass), and `worldgen-link`; keeps Option A's shared `reflectionProbe` shading work directly reusable if/when Option B is built.
