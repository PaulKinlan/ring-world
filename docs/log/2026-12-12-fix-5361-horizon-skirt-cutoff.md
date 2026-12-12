# 2026-12-12 Fix #5361 — `render/horizon-skirt` high-altitude draw distance and horizon cutoff seam

- **Issue:** Closes #5361
- **PR:** #5380 (`antigravity/fix-5361-horizon-skirt-cutoff`)
- **Owner:** `render-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Files owned:** `packages/render/src/horizon-skirt/**`, `docs/log/2026-12-12-fix-5361-horizon-skirt-cutoff.md`

## Root Cause Analysis

Reproducing `arcward.app/r/harza-kelsun-viste/fo-bo/39.054,42.944?t=0.527&look=5.3,4.9&class=small` at `h = 50.0 km` identified two compounding causes for the sharp cutoff across the ring floor:

1. **Short fixed outer radius (`SKIRT_OUTER_MAX_M = 280_000`):** `computeSkirtRange(ring)` in `packages/render/src/horizon-skirt/geometry.ts` capped `outerM` at `280 km` regardless of camera altitude `camH`. On `small` (`R = 5,006.58 km`, `C = 31,457.28 km`), at `h = 50 km`, the geometric horizon tangent sits at `708 km` (`pitch = +4.9°` screen center hits at `1,255 km`), and `TerrainPass` `defaultMaxDrawDist` is `600 km` (`selectTilesInto` reaches `~543 km`), so the `280 km` skirt ended well short of both `TerrainPass` edge coverage and the tangent horizon (`~ -8.56°` depression right inside the lower viewport).
2. **Geometric cliff and shading discontinuity at `r -> outerM` against `HifiSkyPass` / `SkyPass`:** Because a ring world curves upward indefinitely rather than ending at a spherical limb, any finite `outerM` lies inside the frustum unless the skirt outer boundary converges to the sky arch:
   - **Geometry:** `skirt.wgsl` placed vertices at `finalH = surfH - biasM` (`surfH - 210 m` past `24 km`), leaving a step discontinuity against `HifiSkyPass`/`SkyPass` (`h = 0` datum cylinder).
   - **Shading:** `skirt.wgsl` shaded with camera-local `frame.sunDir`, `sunScale = 1.1`, `ambFloor = 0.16`, ocean Fresnel `skyReflH`, and no `hskyArchOwnAir`, `frame.artDials.y` (`archBrightness`), or `star.luminositySun`, whereas `HifiSkyPass` (`hskyShadeInnerArch` + `hskyArchOwnAir`) and `SkyPass` evaluate hit-point surface light (`lightSampleAtVec4x4`), `farArchMix` (`sunScale = mix(1.15, 2.55, farArchMix)`), specular ocean glint without near Fresnel sky reflection, and (in `atmo-hifi` mode) `hskyArchOwnAir` + `archBrightness` prior to `skyFarAtmosphere` + near atmosphere (`apply.wgsl` / `atmosphere.wgsl`).

## Changes

- **`packages/render/src/horizon-skirt/geometry.ts`:**
  - Extended `computeSkirtRange(ring, camH = 0)` so altitudes above `SKIRT_HIGH_ALT_START_M` (`5_000 m`) expand `outerM` smoothly at `SKIRT_HIGH_ALT_SLOPE = 38` up to `SKIRT_OUTER_HIGH_ALT_MAX_M = 2_400_000 m` (still clamped to `0.25 * circumferenceM`, and keeping `<= 5_000 m` / omitted `camH` at `280_000 m`). At `h = 50 km` on `small`, `outerM = 1_990_000 m`.
  - Expanded `SkirtUniforms` to `SKIRT_UNIFORM_FLOATS = 28` (112 bytes), adding `arch: vec4<f32>` (`archBlendStartM`, `outerM`, `archStarLum`, `hasHifiSky`), ensuring `archBlendStartM >= 1.25 * nearReleaseM` so inner terrain-occlusion release completes cleanly before outer taper starts.
- **`packages/render/src/horizon-skirt/pass.ts`:**
  - Included `lightWgsl` from `@arcward/light` in `buildOverviewSkirtShaderWgsl`.
  - Detected `HifiSkyPass` vs M1 `SkyPass` from `ctx.passes` (zero allocations, falling back to `Boolean(ctx.targets)` when `passes` is absent) and passed `hasHifiSky` in `packSkirtUniforms` for both `#prepareFrame` and `prepass`.
- **`packages/render/src/horizon-skirt/skirt.wgsl`:**
  - Tapered `finalH` smoothly to `0.0` across `[archBlendStartM, outerM]` in shared `computeSkirtVert` (keeping `vs` and `vsPrepass` depth bit-identical).
  - When `in.edgeT > 0.001`, smoothly converged fragment radiance toward the exact pre-atmosphere `HifiSkyPass` (`hasHifiSky > 0.5`) / `SkyPass` inner-arch formula (`archLod`, hit-point `lightSampleAtVec4x4`, `farArchMix`, `specArch`, `hskyArchOwnAir`, and `-ffast-math`-guarded `frame.artDials.y`).
- **Tests:**
  - `packages/render/src/horizon-skirt/geometry.test.ts`: verifies altitude range scaling (`0 m`, `5 km`, `50 km`, `150 km`), compact-ring clamping, `arch` uniform packing, and M1/NaN guards.
  - `packages/render/src/horizon-skirt/pass.test.ts`: verifies WGSL shader composition (`f32` + `f16`, Metal 3 `-ffast-math` guards, no `pow(`), and `hifi-sky` vs `sky` mode uniform packing.
  - `packages/render/src/horizon-skirt/pass.browser.test.ts`: Metal 3 WebGPU continuity and `measureBudget` frame-budget test at `h = 50 km` on `harza-kelsun-viste` (`small`, `t = 0.527`, `look = [0°, -2°]` spanning `280 km` through `1,990 km` into `HifiSkyPass` and M1 `SkyPass` on land and ocean).

## Verification & Measurements (Apple Metal 3)

- **`pass.browser.test.ts` (`chromium-isolated`, Metal 3):** `5/5` tests passed:
  - `OverviewSkirtPass` `encodeMs = 0.004 ms` (`raw = 0.004 ms`, `factor = 1.00x`).
  - `50 km` `harza-kelsun-viste` (`small`, `t = 0.527`, 192x128 vertical scanline across skirt -> `1,990 km` -> sky arch):
    - M1.5 `HifiSkyPass` land max adjacent-row luma step = `5.07 / 255` (`minLuma = 104.1`, `aroundStep = [127, 123, 118, 113, 111]`, strictly monotonic grazing curve, threshold `< 8`).
    - M1.5 `HifiSkyPass` ocean max adjacent-row luma step = `1.86 / 255` (`minLuma = 101.0`, `aroundStep = [107, 105, 104, 103, 102]`, threshold `< 4`).
    - M1 `SkyPass` land max adjacent-row luma step = `7.14 / 255` (`minLuma = 104.3`, `aroundStep = [133, 126, 119, 116, 115]`, threshold `< 10`).
- **Live `apps/web` visual inspection (`after-5361-look49.png`):** Rendered `/r/harza-kelsun-viste/fo-bo/39.054,42.944?t=0.527&look=5.3,4.9&class=small&alt=50000` (`1280x720`, `Fly`, `h = 50.0 km`, `0` console/page errors); confirmed zero hard straight floor cutoff across the `280 km` line and continuous transition from `TerrainPass` -> `OverviewSkirtPass` -> curving `HifiSkyPass` arch.
- **Full uncached strict check:** run on latest commit merged with `origin/main` (recorded in PR #5380 check comment).
