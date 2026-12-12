# 2026-12-12 Fix #5361 — `render/horizon-skirt` high-altitude draw distance and horizon cutoff seam

- **Issue:** Closes #5361
- **Branch:** `antigravity/fix-5361-horizon-skirt-cutoff`
- **Owner:** `render-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Files owned:** `packages/render/src/horizon-skirt/**`, `docs/log/2026-12-12-fix-5361-horizon-skirt-cutoff.md`

## Root Cause Analysis

Reproducing `arcward.app/r/harza-kelsun-viste/fo-bo/39.054,42.944?t=0.527&look=5.3,4.9&class=small` at `h = 50.0 km` identified two compounding causes for the sharp cutoff across the ring floor:

1. **Short fixed outer radius (`SKIRT_OUTER_MAX_M = 280_000`):** `computeSkirtRange(ring)` in `packages/render/src/horizon-skirt/geometry.ts` capped `outerM` at `280 km` regardless of camera altitude `camH`. On `small` (`R = 5,006.58 km`, `C = 31,457.28 km`), at `h = 50 km`, the geometric horizon tangent sits at `708 km` and `TerrainPass` `defaultMaxDrawDist` is `600 km` (`selectTilesInto` reaches `~543 km`), so the `280 km` skirt ended well short of both `TerrainPass` edge coverage and the tangent horizon (`~ -8.56°` depression right inside the lower viewport).
2. **Geometric cliff and shading discontinuity at `r -> outerM` against `HifiSkyPass` / `SkyPass`:** Because a ring world curves upward indefinitely rather than ending at a spherical limb, any finite `outerM` lies inside the frustum unless the skirt outer boundary converges to the sky arch:
   - **Geometry:** `skirt.wgsl` drew vertices at `finalH = surfH - biasM` (`surfH - 210 m` past `24 km`), leaving a step discontinuity against `HifiSkyPass`/`SkyPass` (`h = 0` datum cylinder).
   - **Shading:** `skirt.wgsl` shaded with camera-local `frame.sunDir`, `sunScale = 1.1`, `ambFloor = 0.16`, ocean Fresnel `skyReflH`, and no `hskyArchOwnAir` or `frame.artDials.y` (`archBrightness`) or `star.luminositySun`, whereas `HifiSkyPass` (`hskyShadeInnerArch` + `hskyArchOwnAir`) and `SkyPass` evaluate hit-point surface light (`lightSampleAtVec4x4`), `farArchMix` (`sunScale = mix(1.15, 2.55, farArchMix)`), specular ocean glint without near Fresnel sky reflection, and (in `atmo-hifi` mode) `hskyArchOwnAir` + `archBrightness` prior to `skyFarAtmosphere` + near atmosphere (`apply.wgsl` / `atmosphere.wgsl`).

## Plan

1. Scale `computeSkirtRange(ring, camH = 0)` above `5 km` altitude smoothly up to `SKIRT_OUTER_HIGH_ALT_MAX_M = 2_400_000 m` (keeping `<= 5 km` and omitted `camH` at `280_000 m` for full backwards compatibility).
2. Taper `finalH -> 0.0` smoothly past `TerrainPass` coverage (`archBlendStartM .. outerM`) and converge `skirt.wgsl` shading across the same blend zone to the exact pre-`skyFarAtmosphere` formula of `HifiSkyPass` (when `ctx.targets` / `atmo-hifi` is active) or `SkyPass` (M1 fallback), including hit-point `lightSampleAtVec4x4` evaluation.
3. Add unit tests (`geometry.test.ts`, `pass.test.ts`) and Metal 3 WebGPU continuity/budget tests (`pass.browser.test.ts`), inspect rendered Metal 3 PNGs, and run uncached `TURBO_FORCE=true pnpm check --strict`.
