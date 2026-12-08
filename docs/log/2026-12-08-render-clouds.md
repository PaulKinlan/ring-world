# 2026-12-08 render-clouds (issue #159)

Tool: Antigravity, model `fable-5.2-xhigh` (swarm worker `worldgen-terrain`). Branch
`antigravity/render-clouds-159` from `main` `961b642`, draft pull request #366.

## Goal

Volumetric clouds and cloud shadows per `docs/tasks/render-clouds.md`.

## State

Started; nothing but this log is written yet. The task depends on
`render-atmosphere-hifi` (#154, PR #303) and `render-taa` (#157, PR #346), both open, and
on the contracts of #151 (PR #334, ready, not merged). So this is staged behind a flag
against a local mirror, and the pull request stays draft until they land.

## What I learned reading before writing

- **Contract (PR #334, `origin/antigravity/contract-render-hifi-151`):**
  `PASS_ORDER.clouds = 310`. `FrameContext.targets?.views.motion` is `rg16float` at the
  internal size: this frame's uv minus last frame's, jitter removed. The frame uniforms
  gain `prevViewProj`, `cloudShadow` (camera-relative position to shadow-map uv,
  identity when there is no map), `jitter`, `internalSize`, `wind` (xy m/s along +s and
  +u, z gust, w wind time). `QUALITY_TIERS[level]` has `cloudScale` 0.25, `cloudSteps`
  32 laptop and 96 hero, `cloudLightSteps` 3 and 6, `cloudHistoryFrames` 16 on laptop.
- **Reference:** `demos/proof-of-look/src/wgsl-passes.js` `marchClouds` (line 771) and
  `wgsl-common.js` `cloudCoverage`, `cloudDensity`, `cloudShadow` (lines 315 to 357).
  Extinction `sigma = 0.045` per metre of density, light steps growing by 1.9 from 40 m,
  three multiple-scattering octaves (`a *= 0.55, b *= 0.4, c *= 0.6`), two-lobe phase
  `mix(hg(0.75), hg(-0.2), 0.35)`, powder `1 - exp(-dens * sigma * 220)`, march to 70 km.
  The demo's layer is a flat slab between two heights.
- **Frame of the real passes** (`packages/render/src/atmosphere/atmosphere.wgsl`): the
  camera is at the origin, x is along +s, y is across the ring (+u), z is up towards the
  axis. The floor curves up, so a cloud layer is a shell between two cylinders, not a
  slab. With `rc = 1 - h0/R`, `a = dx*dx + dz*dz`, `b = rc*dz` and, for a shell height
  `H`, `c = (H/R - h0/R) * (2 - H/R - h0/R)` computed on the CPU in float64, the ray
  meets that cylinder at `t = c / (b + sqrt(b*b - a*c))` and `(b + sqrt(...)) / a`, in
  units of `R`. Height above the floor of a camera-relative point `p`, stable in f32 on a
  great ring: `h0 + p.z - p.x*p.x / (sqrt(p.x*p.x + A*A) + A)` with `A = R - h0 - p.z`.
- The weather function `weatherAt` (design 23) does not exist yet; coverage comes from a
  stand-in here.

## Plan

1. `clouds/model.ts`: the maths in TypeScript, mirrored by the WGSL. Coverage remap,
   height profile, shell segments, extinction, optical depth along a ray and straight up
   through the layer, the reprojection test. Tests for the three properties the task
   names: the remap is monotonic, shadow map and march agree on optical depth within 5%
   for a test volume, reprojection rejects disoccluded pixels.
2. `clouds/noise.ts` and its WGSL: bake the 128-cubed shape and 32-cubed detail noise in
   compute, and the 2D weather map round the camera.
3. `clouds/pass.ts` (order 310, behind `?flags=render-clouds`): march at quarter
   resolution with a blue-noise offset, reproject, upsample by depth, composite.
4. `clouds/shadowmap.ts`: top-down transmittance each frame.
5. Workbench, `tools/bench/gpu-checks/render-clouds.ts`, `tools/bench/scenes/ref-high-day.ts`.

## Progress

- Claimed #159, opened draft #366, read the task, the contract branch, the demo and the
  atmosphere pass.
- Merged `origin/main` `d998700` (contains `#334` / `#151` `contract-render-hifi`), so all
  shared pass/uniform/tier/target definitions are imported directly from `@arcward/core`
  with no local contract mirror (commit `bd0c390`).
- Implemented the full `render-clouds` slice (continued under Antigravity model `auto`
  after swarm quota rotation):
  - `packages/render/src/clouds/model.ts` (+ `model.test.ts`, 14 Node tests): float64
    shell-constant cylindrical geometry, f32-safe `heightAboveFloor`, monotonic
    `coverageRemap`, `heightProfile`, `erode`, `cloudDensity`, 16-sample
    `shadowOpticalDepth`, allocation-free `cloudShadowMatrix(..., out)`, `reprojectUv`,
    `historyValid`, `henyeyGreenstein`, and 3-octave Wrenninge `starLightEnergy`.
  - `packages/render/src/clouds/wgsl-common.ts`: float64 `wrapPeriod` over
    `WEATHER_PERIOD_M = 224_000 m`, `weatherSeedFromRing`, deterministic periodic
    stand-in `weatherAtStandIn` / `WEATHER_FIELD_WGSL`, low-detail arch helper
    `archCloudAt` / `ARCH_CLOUD_WGSL`, and `CLOUD_MATH_WGSL`.
  - `packages/render/src/clouds/noise.ts` (+ `noise.test.ts`, 6 Node tests): one-time
    per-device compute bake of tileable `128³` Perlin-Worley shape and `32³` inverted
    Worley detail `rgba8unorm` 3D textures (ref-counted via `WeakMap<GPUDevice, ...>`),
    plus a dirty-tracked rolling `256×256` 2D weather map spanning `160 km` snapped to
    whole texels in float64.
  - `packages/render/src/clouds/shadowmap.ts`: `CloudShadowMap` (`128²` laptop / `256²`
    hero `rgba16float`, `40 km` extent, 16 slant samples matching `shadowOpticalDepth`)
    plus per-device `CloudShadowResources` (neutral 1×1 white fallback) and
    `cloudShadowAtWgsl(group)`.
  - `packages/render/src/clouds/pass.ts`: `CloudsPass` (`flag = 'render-clouds'`,
    `PASS_ORDER.clouds = 310`), pipeline-specialized quarter-resolution march
    (`QUALITY_TIERS.laptop`: 32 view / 3 light steps; `QUALITY_TIERS.hero`: 96 view / 6
    light steps with empty-space stride skipping), near-air aerial insertion matching
    `SKY_ATMOS_WGSL`, ping-pong temporal reprojection with depth-validated 2×2 history
    fetch, `cloudHistoryValid` disocclusion rejection, and depth-aware 3×3 variance
    clamping, plus full-res bilateral depth-aware upsample & premultiplied composite.
    Synthesizes an unjittered fallback `prevViewProj` only when `ctx.targets` is absent
    and `ctx.view` moves (until `#152` populates `frame.prevViewProj`).
  - `packages/render/src/clouds/workbench.ts` & `packages/render/workbench/clouds.html`:
    standalone interactive workbench (`SkyPass`, synthetic `TerrainPass`, preview pass
    multiplying sunlit terrain via `cloudShadowAtWgsl(1)`, optional near conifer
    silhouettes, `AtmospherePass`, `CloudsPass`).
  - `packages/render/src/clouds/pass.browser.test.ts`: WebGPU compile, neutral & live
    `cloudShadowAt`, baked `128³`/`32³` noise range + wrap seam continuity, 8×8 GPU
    shadow map vs 256-step GPU march optical depth check (`< 5%`), near/sky/far depth
    ordering, first-frame disocclusion rejection, tier switch, CPU encode time, and
    vacuum/clear-sky pass-through.
  - `tools/bench/scenes/ref-high-day.ts` & `tools/bench/gpu-checks/render-clouds.ts`:
    noon open-downs reference scene and standalone headless GPU check script (laptop/hero
    internal scales + 7 shots + 20 s moving-weather WebM capture).
- **CPU verification passed:** `biome check` 12/12 files (0 errors, 0 warnings),
  `@arcward/render` `tsc --noEmit`, `@arcward/tool-bench` `tsc --noEmit`,
  `node tools/check/src/cli.ts` (`layers, imports, determinism, task files, wgsl`),
  Vitest Node `src/clouds` `2/2` files (`20/20` tests), and `tools/bench/src/*.test.ts`
  `5/5` (`18/18` tests).
- **Found outside scope:** Filed unassigned issue #403 (`found, bug, size-S`) —
  `tools/bench/visual/visual.test.ts` hardcodes exactly 4 `ref-*` scenes and fails when
  `tools/bench/scenes/ref-high-day.ts` is present without committed baselines. Left
  `tools/bench/visual/**` untouched to stay strictly inside #159 `owns`.
- **Next:** Run `src/clouds/pass.browser.test.ts` and
  `node tools/bench/gpu-checks/render-clouds.ts --headless` under the Mac GPU lock,
  inspect screenshots and the 20 s moving-weather capture, record real-GPU numbers, and
  hold PR #366 draft until `#154`, `#157`, and `#403` land.
