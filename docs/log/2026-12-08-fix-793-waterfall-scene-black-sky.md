# 2026-12-08 — Fix below-datum black upper sky and waterfall bench scene placement (#793)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** Closes #793
- **Branch:** `antigravity/fix-793-waterfall-scene-black-sky`

## Root causes

1. **Solid black upper sky on below-datum cameras (`h <= 0` inside the habitable ring basin):**
   - On a ringworld, `h = 0` is sea-level datum rather than the exterior ring hull; canyons, ocean basins (such as the old `waterfall.ts` coordinates `{ ts0: 2, s: 12, u: -48 }` where `baseHeightAt = -203.4 m`), and wading/swimming or post-path `Walk` cameras legitimately dip below `h = 0` while remaining inside the ring's atmosphere shell.
   - `AtmospherePass`, `AtmosphereLUT`, `froxel.wgsl`, and `apply.wgsl` already treated `eh > -0.1 && |u0Norm| <= 1` as inside the habitable air shell, but `HifiSkyPass`, `SkyPass`, and `packHifiAtmosUniforms` passed raw negative `ctx.view.h` straight into `makeSkyCameraSetup` / `writeSkyCameraUniforms`.
   - For any `h < 0` (even `-0.1 m`), `eh < 0` and `cCyl = eh * (2 - eh) < 0`: both `hifi-sky.wgsl` and `sky.wgsl` classified the camera as outside the ring cylinder in deep space, intersecting the unlit underside of the exterior ring hull immediately above the camera (`hitOuter = true`, `ndl = 0`) and setting `insideAir = false` / `hasNear = false`, leaving sunlit daytime clouds and water floating in front of a pitch-black upper sky.

2. **`gpu.waterfalls = 0.000 ms` on `tools/bench/scenes/waterfall.ts`:**
   - The scene's placeholder keyframes `{ ts0: 2, s: 12, u: -48, h: 22 }` on `/r/amber-hollow?class=tuned&t=0.45` (`R = 347,415 km`, `W = 14,432 km`) sat over deep open ocean (`groundH = -203.4 m`), with the nearest deterministic worldgen waterfall feature `7,453 km` away — far outside `WaterfallsPass` culling range (`12 km` for cataracts, `500 km` for rim cascades).

## Changes

- **`packages/render/src/sky/geometry.ts`:** Added `SKY_BASIN_MIN_H_M = 0.05`, `SKY_BASIN_MIN_EH = -0.1`, and `clampSkyBasinHeightM(ring, uMetres, hMetres)` to clamp habitable-basin heights (`-0.1 * R < h <= 0.05` and `|u| <= W / 2`) just above datum while leaving above-datum and genuinely exterior deep-space cameras unchanged.
- **`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`**, **`packages/render/src/atmosphere-hifi/uniforms.ts`**, **`packages/render/src/sky/pass.ts`:** Applied `clampSkyBasinHeightM` before packing sky/atmosphere uniforms so `HifiSkyPass`, `AtmosphereHifiPass`, and M1 `SkyPass` stay inside the ring cylinder (`cCyl > 0`, `eh > 0`, `insideAir = true`) in below-datum basins with zero horizon seam.
- **`tools/bench/scenes/waterfall.ts`:** Pointed the 8-second sweep at the deterministic `2,112 m` wet rim cascade in province `26` on `/r/amber-hollow?class=tuned&t=0.45` (`ts0 = 209408`, `u = -7,215,990 m`, `Q = 185.9 m^3/s`, loaded in the initial camera-column window).
- **Tests:** Added unit tests in `packages/render/src/sky/geometry.test.ts` and `packages/render/src/atmosphere-hifi/lifecycle.test.ts`, plus a WebGPU browser regression test in `packages/render/src/atmosphere-hifi/pass.browser.test.ts`.

## Verification & real Apple Metal 3 measurements

- **Below-datum sky repro (`amber-hollow?class=tuned&t=0.45`, `h = -0.1 m`, `1280x720`, full M1.5 flags, Apple Metal 3):**
  - Before: upper sky mean RGB `[20.9, 21.0, 24.1]` (and `[16.4, 16.8, 19.4]` post-path with `render-post`), dark exterior hull behind bright clouds.
  - After: upper sky mean RGB `[132.4, 157.5, 188.8]` (and `[74.0, 97.4, 150.1]` post-path with `render-post`), daytime blue sky + ring arch restored.
- **Official bench CLI (`node tools/bench/src/cli.ts --headless --duration 4 waterfall`, Apple Metal 3, `high`, `0` errors):**
  - `gpu.waterfalls`: `n = 73`, `p50 = 0.61 ms`, `p95 = 2.94 ms` (up from `0.000 ms`; full-stack hifi framing visually verified with 2.1 km waterfall ribbon + volumetric mist plume).
  - `gpu.sky`: `n = 73`, `p50 = 0.34 ms`, `p95 = 2.00 ms`.
  - `gpu.atmosphere`: `n = 73`, `p50 = 0.37 ms`, `p95 = 2.28 ms`.
- **Checks:**
  - `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
  - `pnpm --filter @arcward/render exec vitest run --project node src/sky/ src/atmosphere-hifi/` — 9 files / 39 tests passed.
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts` — 8/8 passed (golden diff `0.02%`).
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts` — 10/10 passed.
  - `pnpm --filter @arcward/render run typecheck` + `pnpm --filter ./tools/bench run typecheck` + `pnpm exec biome check` — clean.
