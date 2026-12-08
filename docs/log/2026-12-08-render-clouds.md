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

## Real-GPU verification (`apple metal-3`, Chromium `159.0.8154.6`, headless)

### Round 1 (before fixes)
- Fixed one WGSL parse error in `CLOUD_REPROJECT_WGSL` (`select()` does not accept
  `mat4x4<f32>`; switched to conditional branch on `cu.temporal.z > 0.5`).
- `src/clouds/pass.browser.test.ts`: **2/2 PASS** (`1.42 s`, GPU shadow map vs 256-step
  GPU march `shadowRelErr = 0.15%`, median CPU encode `0.005 ms`, 0 validation errors).
- `node tools/bench/gpu-checks/render-clouds.ts --headless` exposed two issues:
  1. **Real WebGPU validation bug on quality toggle:** `CloudShadowMap.#ensure` destroyed
     the replaced `256²`/`128²` shadow texture synchronously during `encode()`, while an
     earlier pass in the same `CommandEncoder` (the workbench ground-shadow preview at
     order 210) still referenced the prior frame's `CloudShadowResources` bind group.
  2. **Grazing-horizon bilateral stair-stepping** (visible in round-1 shots `01`, `03`,
     `05`, `06`): keying the full-res bilateral upsample on the curved cloud-shell exit
     `seg.y` rejected vertical bilinear interpolation across unobstructed open-sky rows
     near the horizon where `seg.y` climbs steeply from ~28 km to 70 km, dropping back
     to 4×4 nearest-neighbor lookup.
- Round-1 raw 60 Hz rAF `gpu.clouds` (no `tonemap` column yet, 159 weather updates / 5 s):
  - laptop `1440×810` (`360×203`, `128²` shadow): `1.052 / 2.849 ms` p50/p95 (max `3.518`)
  - laptop `1920×1080` (`480×270`, `128²` shadow): `1.644 / 3.204 ms` p50/p95 (max `4.619`)
  - hero `1920×1080` (`480×270`, `256²` shadow): `2.886 / 5.016 ms` p50/p95 (max `5.620`)
  - hero `2560×1440` (`640×360`, `256²` shadow): `3.294 / 4.023 ms` p50/p95 (max `7.298`)

### Round-2 fixes and optimizations
- `packages/render/src/clouds/shadowmap.ts`: 2-frame deferred texture retirement
  (`#retireNow` / `#retirePrev` flushed on subsequent `encode()` and drained in
  `destroy()`). Added a same-encoder `high -> low` / `low -> high` regression assertion
  binding `CloudShadowResources.for(device).bindGroup` before `pass.encode(ctx)` in
  `packages/render/src/clouds/pass.browser.test.ts`.
- `packages/render/src/clouds/pass.ts`:
  - Packed opaque depth limit `tLimitKm` through `rawDepth.w -> histDepth.y` so the
    composite bilateral upsample keys on real opaque occlusion boundaries (not shell exit
    `seg.y`), added a 1-tap hardware bilinear sky fast path when all 4 neighbors are open
    sky (discarding clear sky `a >= 0.9995`), and early-discarded opaque pixels strictly
    closer than `max(0, baseM - h0)`.
  - Hoisted loop-invariant 3-octave two-lobe HG phase weights (`ph0`, `ph1`, `ph2`) and
    solar transmittance endpoints (`sunRadBase`, `sunRadTop`) out of the march loop.
  - Replaced per-step `sqrt`/division in `cloudHeightAboveFloor` inside the march and
    light loops with parabolic `fastHeightAboveFloor` using CPU-computed
    `invTwoR = 1 / (2 * (R - h0))` (exact `cloudShellSegment` intersection retained).
  - Reused local weather sample inside the light-march loop, exited the light loop once
    rising past `effTopM`, skipped sub-pixel `32³` detail fetches beyond 26 km (view) and
    14 km (light), ended rays at `T < 0.02`, and added loop-free stride-2 (empty shape) /
    stride-4 (empty weather on hero) empty-space skipping with full rewind on hit.
  - Skipped the 3×3 neighborhood variance clamp in `CLOUD_REPROJECT_WGSL` on clear-sky
    texels (`raw.a >= 0.9995 && hist.a >= 0.9995`).
  - Lifted shadowed cumulus base ambient slightly (`heightAo = 0.50 + 0.50 * hf`).
- `packages/render/src/clouds/noise.ts` & `wgsl-common.ts`: reduced rolling weather map
  from `256²` to `128²` (`1.25 km/texel` over `160 km`, update epsilon `8 m`, reducing
  dispatches from 159 to 46 per 5 s window at `12×` wind), tuned shape Worley octave
  weights to `0.50 / 0.32 / 0.18`, and tightened `DETAIL_PERIOD_M` from `1520 m` to
  `1100 m`.
- `tools/bench/gpu-checks/render-clouds.ts`: added `gpu.tonemap p50` reference column
  for Apple Metal 3 60 Hz DVFS context and aligned caveat text to `wind 12×`.

### Round 2 results (`docs/log/gpu/2026-12-08-render-clouds.md`)
- CPU checks: `biome check` 12/12 (0 err/warn), `@arcward/render` + `@arcward/tool-bench`
  `tsc --noEmit`, `node tools/check/src/cli.ts`, Vitest Node `src/clouds` 2/2 (20/20),
  `tools/bench/src/` 5/5 (18/18) — all PASS.
- `src/clouds/pass.browser.test.ts`: **2/2 PASS** (`701 ms`, `shadowRelErr = 0.16%`,
  median CPU encode `0.005 ms`, 0 validation errors, quality-toggle regression passes).
- `node tools/bench/gpu-checks/render-clouds.ts --headless`: **exit 0, 0 errors**,
  steady-state last-frame CPU encode `0.020 ms`, `60.0–60.1 fps` across all 4 rows.
- Raw 60 Hz rAF `gpu.clouds` timestamps (reported verbatim; **OVER** raw budget caps
  alongside heavily downclocked single-tap `gpu.tonemap` under Metal 3 60 Hz DVFS,
  consistent with `#295` / `#361` / `#409`; not scaled or adjusted):

  | Tier | Quarter | Shadow | n | p50 ms | p95 ms | max ms | Budget ms | Status | tonemap p50 |
  | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
  | laptop (`1440×810`, 75% 1080p) | `360×203` | `128²` | 75 | 2.530 | 2.919 | 3.750 | 0.90 | OVER | 1.957 |
  | laptop (`1920×1080`, 100% 1080p) | `480×270` | `128²` | 73 | 2.194 | 4.506 | 5.700 | 0.90 | OVER | 1.734 |
  | hero (`1920×1080`, 75% 1440p) | `480×270` | `256²` | 72 | 3.862 | 7.226 | 7.633 | 1.40 | OVER | 2.904 |
  | hero (`2560×1440`, 100% 1440p) | `640×360` | `256²` | 74 | 4.514 | 8.988 | 9.750 | 1.40 | OVER | 3.335 |

  Note `1920×1080` laptop measured lower raw ms (`2.194`) than `1440×810` (`2.530`) while
  `gpu.clouds / gpu.tonemap` p50 remained `1.27×–1.35×` across all four configurations.
- **Visual inspection of all 7 round-2 JPGs + 20 s WebM**
  (`docs/log/gpu/2026-12-08-render-clouds/`):
  - `01-high-day-noon.jpg`, `03-high-day-shadow-map.jpg`, `06-overcast-deck.jpg`,
    `07-great-ring-noon.jpg`: grazing-horizon 4×4 stair-stepping from round 1 is
    completely gone; distant cumulus layers blend smoothly into the horizon haze beneath
    and in front of the ring arch (including on the great ring at `R = 9.6e11 m`).
  - `02-high-day-off.jpg`: clean clouds-off baseline.
  - `03-high-day-shadow-map.jpg`: bottom-left transmittance inset matches the soft moving
    cumulus shadows cast across the valley floor via `cloudShadowAtWgsl(1)`.
  - `04-first-light-trees.jpg`: low-sun warm cream/amber lighting on cumulus with crisp,
    halo-free near conifer silhouettes (`95–145 m`) in front of clouds.
  - `05-into-star-silver.jpg`: glowing forward-scattering silver rims toward the low star;
    minor quarter-resolution (`320×180` -> `1280×720`) softness remains on the closest
    high-contrast lobe outline as expected at `cloudScale = 0.25`.
  - `clouds-weather-20s.webm` (`1280×720`, wind `18×`, `1200` frames, `240` weather
    updates, 0 errors): overhead deck drifts cleanly across 21 s revealing the arch behind
    it while matching ground shadows glide synchronously across the sunlit hills; zero
    flicker, zero ghost trails, and zero bleeding onto the 5 foreground conifers.

### Round 3 — wired `render-atmosphere-hifi` (`#154`, merged at `98527a3`)
- Merged `origin/main` `98527a3` (bringing in `#403` / PR `#410` and `#154` / PR `#303`) cleanly
  with zero conflicts.
- `packages/render/src/clouds/pass.ts`:
  - Added optional `@group(1)` bindings (`hifiU`, `hifiSkyLight`, `hifiTransTex`,
    `hifiSkyViewTex`, `hifiFroxelTex`, `hifiLutSampler`) on `CLOUD_MARCH_WGSL` backed by
    pre-allocated 1×1 neutral fallback textures and zeroed uniform buffers when detached so
    standalone callers and M1-sky fallback paths require no separate pipeline layout.
  - Added `setAtmosphereResources(resources: HifiAtmosphereResources | null)` (snapshot push,
    matching `#160`) and `setAtmosphereSource(source: HifiAtmosphereSource | null)` (live
    getter queried during `encode()` with handle-equality bind-group caching so quality-tier
    `froxelView` reallocations between 16 and 32 slices never bind a destroyed texture view),
    plus `stats.usingHifiAtmosphere` and automatic temporal-history reset on mode switches.
  - When attached (`cu.hifi.x > 0.5`): computes direct solar endpoints from
    `hifiU.star.xyz * HIFI_INV_SOLAR * hifiSampleTrans(...)` at `baseM` / `topM` (with
    `smoothstep(-0.05, 0.08, sunElev)` horizon roll-off), reads hemisphere sky/ground ambient
    from `hifiSkyLight` (`mix(up, side, 0.40) * 1.35` and `down * 0.95`), and inserts clouds
    into the already-hazed frame buffer using `hifiCloudNearAerial` (matching
    `atmosphere-hifi/apply.wgsl:33-62`, trilinear 3D froxel lookup + Sky-View LUT tail, gated
    to inside the air slab).
- `packages/render/src/clouds/workbench.ts`: defaults to `AtmosphereHifiPass` + `HifiSkyPass`
  + `AtmosphereHifiApplyPass` with `cloudsPass.setAtmosphereSource(hifiAtmosPass)` (pass
  `?atmo=m1` to compare against the M1 `SkyPass` + `AtmospherePass` fallback) and displays the
  active atmosphere source in the HUD stats readout.
- `packages/render/src/clouds/pass.browser.test.ts`: added live `AtmosphereHifiPass` wiring
  assertion covering `high` (32-slice froxel) → `low` (16-slice froxel) reallocation (finite,
  brightened sunlit cloud pixels, `stats.usingHifiAtmosphere === true`) and clean detachment
  via `setAtmosphereResources(null)` (`usingHifiAtmosphere === false`), 0 validation errors.
- `tools/bench/gpu-checks/render-clouds.ts`: logs active `Atmosphere source` and reflects
  the live pass stack in the scene caveat text.
- **Checks (round 3):**
  - CPU: `biome check`, `@arcward/render` + `@arcward/tool-bench` `tsc --noEmit`,
    `node tools/check/src/cli.ts`, Vitest Node `src/clouds/` **2/2 (20/20)** — all PASS.
  - GPU (`apple metal-3`, headless Chromium `159.0.8154.6`):
    - `src/clouds/pass.browser.test.ts`: **2/2 PASS** (`1550 ms`, `shadowRelErr = 0.16%`,
      median CPU encode `0.010 ms`, 0 validation errors).
    - `node tools/bench/gpu-checks/render-clouds.ts --headless --no-video`: **exit 0, 0 errors**,
      `Atmosphere source: render-atmosphere-hifi (#154)`, steady-state last-frame CPU encode
      `0.020 ms`, `59.9–60.0 fps`. (Note: timing rows in `docs/log/gpu/2026-12-08-render-clouds.md`
      are marked **CONTENDED** due to a 5 s lock race overlapping with `render-waterfalls`;
      clean single-tenant round-2 table retained right below.)
  - **Visual inspection of all 7 `#154`-wired JPGs** (`docs/log/gpu/2026-12-08-render-clouds/`):
    - `01-high-day-noon.jpg` / `02-high-day-off.jpg`: clean balanced HDR exposure against
      `HifiSkyPass` and the luminous ring arch, cool blue-violet shadowed bases driven by
      `SkyLightUniforms`, silky seamless horizon blend via the 3D aerial froxel volume (zero
      double-hazing seam), and matching ground shadows across the hills.
    - `03-high-day-shadow-map.jpg`: ridge overlook with haze matching the froxel terrain pass
      and ground shadows aligned to the bottom-left transmittance inset.
    - `04-first-light-trees.jpg`: warm golden-peach ozone/Rayleigh-reddened dawn cumulus tops
      directly from `#154`'s transmittance LUT over slate-blue undersides with crisp zero-halo
      foreground conifer silhouettes (`95–145 m`).
    - `05-into-star-silver.jpg`: luminous forward-scattering silver rims blending naturally into
      the `HifiSkyPass` solar aureole.
    - `06-overcast-deck.jpg` & `07-great-ring-noon.jpg`: deep volumetric overcast relief and
      float64 great-ring (`R = 9.6e11 m`) horizon stability beneath the segmented orbital arch.

### Round 4 — integrated with `render-hifi-integration` (`#152`, `9f7eec7`) & `origin/main` (`f17123d`)
- Merged `origin/main` `f17123d` (including `#85` `render-trees`, `#152` `render-hifi-integration`
  `9f7eec7`, and `#361` `render-atmosphere-hifi` perf `f17123d`) cleanly with zero conflicts.
- `packages/render/src/clouds/pass.ts`:
  - `CloudsPass` now explicitly implements `FrameHookPass` (`Renderer` invokes `resetHistory()`
    on ring changes, teleports `> 100 m`, and explicit history resets, populates `ctx.targets`
    automatically via `HIFI_PASS_ORDERS`, and supplies live curved-ring `frame.prevViewProj` so
    the synthetic fallback matrix only runs in standalone callers lacking `ctx.targets`).
  - Added zero-allocation `HifiFrameContext.passes` auto-discovery for `atmosphere-hifi` when
    neither `setAtmosphereSource` nor `setAtmosphereResources` has been explicitly called (so
    enabling `?flags=atmo-hifi,render-clouds` wires `#154` tables automatically without manual
    glue); passing `null` to either setter pins the standalone `SKY_ATMOS_WGSL` fallback.
- `packages/render/src/clouds/pass.browser.test.ts`: step 9 now tests both automatic
  `HifiFrameContext.passes` discovery (`high`, 32-slice froxel) and explicit `setAtmosphereSource`
  (`low`, 16-slice froxel reallocation) followed by `setAtmosphereResources(null)` staying on the
  fallback even while `atmosphere-hifi` remains listed in `ctx.passes`.
- `tools/bench/gpu-checks/render-clouds.ts`: updated scene caveat to note only `#157`
  (`render-taa`) remains pending on `main`.
- **Checks (round 4, clean single-tenant `bf5c6ce` on green `f17123d` base):**
  - CPU: `biome check` (0 err/warn), `@arcward/render` + `@arcward/tool-bench` `tsc --noEmit`,
    `node tools/check/src/cli.ts`, Vitest Node `src/clouds/` **2/2 (20/20)**, `tools/bench/src/`
    **5/5 (18/18)** — all PASS. Linux CI on `bf5c6ce`: `check: SUCCESS`,
    `Workers Builds: arcward: SUCCESS`.
  - GPU (`apple metal-3`, headless Chromium `159.0.8154.6`, **uncontended**, 0 errors):
    - `src/clouds/pass.browser.test.ts`: **2/2 PASS** (`603 ms`, `shadowRelErr = 0.16%`,
      median CPU encode `0.010 ms`, covering `HifiFrameContext.passes` auto-discovery, explicit
      `setAtmosphereSource` across 32→16 froxel reallocation, and explicit `null` fallback).
    - `node tools/bench/gpu-checks/render-clouds.ts --headless --seconds=20`
      (`2026-12-08T16:03:48.440Z`, `Atmosphere source: render-atmosphere-hifi (#154)`, verbatim
      report in `docs/log/gpu/2026-12-08-render-clouds.md`): exit `0`, `0` errors, steady-state
      last-frame CPU encode `0.015 ms`, `60.0–60.1 fps`, `clouds-weather-20s.webm` (`1280×720`,
      wind `18×`, `1200` frames, `240` weather updates, `0` errors).
    - Raw 60 Hz rAF `gpu.clouds` timestamps (verbatim; **OVER** raw caps alongside downclocked
      single-tap `gpu.tonemap` under Apple Metal 3 60 Hz DVFS — consistent `1.27×–1.37×`
      `tonemap p50` across all four rows; retain `needs-gpu-check` for full-frame active-clock
      profiling):
      - laptop `1440×810` (`360×203`, `128²`): `2.528 / 2.750 / 2.750 ms` p50/p95/max (`tonemap p50 1.904 ms`, `1.33×`) vs `0.90`
      - laptop `1920×1080` (`480×270`, `128²`): `3.616 / 3.883 / 3.883 ms` p50/p95/max (`tonemap p50 2.844 ms`, `1.27×`) vs `0.90`
      - hero `1920×1080` (`480×270`, `256²`): `3.803 / 6.379 / 6.542 ms` p50/p95/max (`tonemap p50 2.966 ms`, `1.28×`) vs `1.40`
      - hero `2560×1440` (`640×360`, `256²`): `8.565 / 9.176 / 9.176 ms` p50/p95/max (`tonemap p50 6.230 ms`, `1.37×`) vs `1.40`
    - Visually inspected all 7 regenerated JPGs (`01`–`07`) and the new `#154`+`#361`+`#152`
      `clouds-weather-20s.webm` (`00:00`–`00:21`): smooth drift of the overhead cumulus bank
      revealing the luminous ring arch and sweeping matching ground shadows across the green
      hills, zero flicker, zero ghost trails, and zero halo bleed on the 5 foreground conifers
      (initial `00:00` frame still shows distant synthetic terrain tiles streaming in, settled by
      `00:01`).

### Round 5 — Ready for review (`origin/main@3a280e7`, post-`#157` `render-taa`)
- Merged `origin/main` at `3a280e7` (including `#157` `render-taa` PR `#346`, `#155` `render-post`,
  `#156` `render-shadows`, `#161` `render-surface-materials`, `#162` `render-vegetation-look`,
  and `#527` `ShadowResources` hooks) with **zero conflicts** and **zero source edits** relative
  to the round-4 Metal 3 capture (`aba77d3` / `bf5c6ce`). Strictly `22` files inside `#159` `owns`
  + `docs/log/**`.
- Post-merge verification (`apple metal-3`, headless Chromium, `0` errors):
  - `biome check` (`11` files) — PASS (0 errors, 0 warnings)
  - `@arcward/render` and `@arcward/tool-bench` `tsc --noEmit` — PASS
  - `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
  - Vitest Node `src/clouds/` — **2/2 files, 20/20 tests PASS** (`537 ms`)
  - Vitest `tools/bench/src/` — **5/5 files, 20/20 tests PASS** (`348 ms`)
  - WebGPU `src/clouds/pass.browser.test.ts` — **2/2 PASS** (`77 ms`, `shadowRelErr = 0.16%`,
    `encodeMedianMs = 0.010`, `0` errors)
  - WebGPU `src/frame/hifi.browser.test.ts` — **4/4 PASS** (`387 ms`, pixel-identical prepass +
    neutral stubs vs M1 terrain)
- Retaining the `needs-gpu-check` label for dedicated active-clock integrated full-frame `gpu.clouds`
  profiling (`0.90` / `1.40 ms` laptop/hero caps). Publishing `CloudShadowMap` into
  `ShadowResources.setCloudShadow` is intentionally left for a separate small frame-wiring follow-up
  alongside wiring the matching `frame.cloudShadow` matrix (so the default identity UV matrix is not
  sampled while `CloudsPass` runs at `PASS_ORDER.clouds = 310`).
