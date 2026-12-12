# 2026-12-11 — Still water freezes over in deep winter (`#5212`, `render-water-ice`)

- **Tool / model:** Antigravity (`gemini-4-neon-high`), worker `render-taa`.
- **Issue / spec:** `#5212` (`docs/tasks/render-water-ice.md`, `docs/design/62-the-land-through-the-year.md` choice SL4).
- **Status:** Wired directly to merged `SEASON_LOOK_WGSL` (`packages/render/src/season-look/index.ts`, `#5207` `PR #5240` @ `5114f4ef3`); temporary local mirror deleted. Ready for `[chromium-slot]` Metal 3 `pass.browser.test.ts` + full `TURBO_FORCE=true pnpm check --strict` and real-GPU timing/screenshots.

## What changed

1. **Deterministic CPU mirrors (`packages/render/src/water/math.ts` + `math.test.ts`):**
   - Added `waterIceDrive(snow, leaf, snowLineShiftM)`, `waterIceFactor(snow, leaf, snowLineShiftM, kindId, speedMps, depthM, patchNoise01)`, `waterIceFrostDust(depthM, snow, patchNoise01)`, `waterIceRoughness(frostDust)`, and `waterIceAlbedo(depthM, frostDust)`.
   - `waterIceDrive` is strictly `0` at `NEUTRAL_SEASON_LOOK` (`snow = 0, leaf = 1, snowLineShiftM = 0`) and for light frost (`snow <= 0.35`), rising smoothly across `snow = 0.35..0.85` with cold scaling (`1 - leaf` and `-snowLineShiftM / 600 m`).
   - `waterIceFactor` applies **only** to still water (`kindId === WATER_KIND_IDS.lake` and low flow speed `1 - smoothstep(0.12, 0.45, speed)`), returning `0` on `river`, `stream`, `sea`, and `none`. Shallow shorelines (`depthM` small) freeze before deeper lake centers (`threshold = 0.08 + clamp(depthM / 5, 0, 1) * 0.62 + (patchNoise - 0.5) * 0.16`).
2. **Water shader & pass (`packages/render/src/water/water.wgsl`, `packages/render/src/water/pass.ts`):**
   - **Vertex (`computeWaterVert`):** Attenuates Gerstner wave `ampScale` and ripple `activity` by `(1 - vertIce)` on still lakes when `frame.season.z > 0.35`, eliminating waves without changing water level (`surfaceM`).
   - **Prepass (`fsPrepass`):** Flattens prepass normals toward the smooth ring surface normal and blends `waterSurface.b` roughness toward `0.24` on frozen lakes for crisp SSR reflections.
   - **Lit fragment (`fs`):** Samples static world-space frost variation (zero `timeS` scrolling) only when `kindIdFs == 2u && frame.season.z > 0.35`, flattens normals toward `in.worldNormal`, skips redundant liquid `sceneCopy` refraction and liquid reflection fetches on solid ice (`iceCover >= 0.999`), suppresses liquid foam, and blends pale glacial blue-white ice albedo (`mix((0.58,0.72,0.82), (0.44,0.61,0.75))` -> `(0.80,0.86,0.91)` with shore-biased frost dusting), roughness `0.14..0.42`, air-ice Fresnel (`F0 = 0.018`), and winter GGX specular.
   - **Zero neutral / river cost:** When `frame.season.z <= 0.35` (including neutral `0`) or `kindId != 2u` (rivers, streams, seas), none of the ice blocks execute — pixels and texture fetches are unchanged.
3. **Tests (`packages/render/src/water/math.test.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
   - Pure-Node math tests verifying neutral invariance, light-frost cutoff, river/stream/sea/inflow exclusion, shore-first early-winter freezing, full deep-winter freezing, cool blue/frosted albedo & roughness bounds, and non-finite safety.
   - Shader composition test verifying both f32 and f16 water WGSL variants wire the season helpers and solid-ice fast-path guard.
   - WebGPU browser test (`pass.browser.test.ts`) verifying bit-exact neutral invariance on `mirror-lake`, deep-winter lake freeze with zero wave motion between `timeS = 1.5` and `8.5`, and bit-exact river invariance on `river-bend` at deep winter.

## Real-GPU Apple Metal 3 Verification (`src/water/pass.browser.test.ts`, `f16=true`, `sw=false`)

- `src/water/pass.browser.test.ts`: **`7/7` PASS in `437 ms`** (`0` WebGPU validation errors, `f16=true`, `software=false`):
  - `mirror-lake` neutral invariance (`undefined` vs `NEUTRAL_SEASON_LOOK`): bit-exact `maxNeutralDiff === 0`.
  - `mirror-lake` deep winter (`snow=0.96, leaf=0, snowLineShiftM=-950`): freezes into brighter cool ice (`changedPixels > 200`, `winterLumaSum > 1.15x neutral`) with zero wave motion across `timeS = 1.5..8.5` (`maxWinterTimeDiff < 1e-4`).
  - `river-bend` deep winter: bit-exact `maxRiverDiff === 0` (rivers stay completely flowing & unchanged).
  - `[render-water/flying]` warm frame CPU: `0.037 ms` (`f16=true`, `sw=false`, `shallowRGB=144.2/203.0/194.4`, `deepRGB=21.6/64.6/92.7`).
- Keeping `needs-gpu-check` label per `docs/tasks/render-water-ice.md` for live visual inspection of ice reflections once `?flags=season-look` is tried in-world.
