# 2026-12-08 — render-sky (`#32`)

**Agent:** Antigravity (Gemini 4 Neon XHigh)  
**Branch:** `antigravity/render-sky-1`  
**PR:** #139 (`Closes #32`)  
**Task:** `docs/tasks/render-sky.md`

## What was done

Implemented the full-screen analytic sky pass (`order = 100`, `name = 'sky'`, gated behind `export const flag = 'render-sky'` per `docs/decisions/2026-12-08-render-pass-conventions.md` #1 and `docs/decisions/2026-12-08-rr5-early-skeleton-and-deploy.md` until `m1-integration` removes flags):

- **`packages/render/src/sky/geometry.ts` & `geometry.test.ts`**:
  - Pure float64/TS mirror of the shader's dimensionless camera-relative geometry (`docs/design/21-player-movement-and-camera.md` precision rule 5), plus zero-allocation `writeSkyCameraUniforms()` and float32 mirror `intersectRingF32()`.
  - Cancellation-free ray-cylinder intersection using `cCyl = eh * (2 - eh)` and Citardauq's formula, holding full float32 precision even at `h = 2 m` on a `153M km` great ring (`eh = 1.3e-11`), and cleanly supporting altitudes up to `100,000 km` (including outside-cylinder exterior hull + through-ring inner surface hits when `h > 2R` on small rings).
  - Cancellation-free analytic rim wall intersection at `u = ±W/2` up to `rimWallHeightM`, uniform thin-shell airmass calculation (`m1` local, `m2` far arch), shadow-plate cylinder intersection (near + far), and inertial celestial frame transform locked to ring spin + camera angle.
  - 9 unit tests verifying `01-physics-and-scale.md` elevation `phi / 2`, distance `2r sin(phi / 2)`, apparent arch width `w / (2r sin(phi / 2))`, ground rise `d^2 / (2r)`, `sNorm` continuity across `s = 0`, float32 precision near `s = 0`, `C/2`, and `C`, rim walls, 2 m–100,000 km heights, airmasses, shadow-plate alignment, and inertial starfield invariance.
- **`packages/render/src/sky/atmosphere.ts` & `atmosphere.test.ts`**:
  - Shared flat-slab / thin-shell atmosphere model (`skyAtmosParams`, `atmosTransmittance`, `evalNearAtmosphere`, `evalFarAtmosphere`, and `SKY_ATMOS_WGSL`) exported so Wave 4's `render-atmosphere` can include the exact same haze maths and match the sky pass at the far plane within `< 1%`.
- **`packages/render/src/sky/overview.ts` & `overview.test.ts`**:
  - Deterministic, ring-seeded seamless stand-in `OverviewData` generator (`2048 × 64`, periodic in `sNorm`, respecting `oceanFraction` and rim-side spill mountains, RGBA8 linear albedo with `A = waterMask` + `Float32Array` heights).
  - Core-WebGPU-filterable `r16float` height encoder (`float32ToFloat16`), power-of-2 horizontal downsampler for overviews exceeding `maxTextureDimension2D` (e.g. `16384` on `8192`-limit devices), and wrapping box-filtered albedo mip chain (`buildAlbedoMipLevels`) for shimmer-free hairline arches.
- **`packages/render/src/sky/light-compat.ts`**:
  - Exact 16-float `FrameUniforms.light` compatibility bridge matching `@arcward/light` (PR #123): reads `frame.light` whenever populated (`frame.light[0].y > 0`), and transparently falls back to packing from `ctx.ring` / `ctx.timeS` while `render-core`'s placeholder `defaultLight` zeros `frame.light`.
  - Uses `lightSampleAtVec4(l0, l1, l2, sNorm, uNorm)` instead of passing `array<vec4<f32>, 4>` by value (see Apple Metal finding below).
- **`packages/render/src/sky/sky.wgsl` & `pass.ts`**:
  - Full-screen triangle writing **no depth** (no `depthStencil` on pipeline or render pass).
  - Sub-pixel energy-conserving arch band coverage (antialiased wide curves on tuned/small rings and continuous glowing hairline on orbital/great rings), trilinear overview sampling, height-gradient relief, Fresnel Blinn-Phong solar water glint, far-arch thin blue atmospheric limb, flat-slab near atmosphere with Rayleigh/Mie forward phase and twilight/eclipse warmth, quadratic Eddington limb-darkened star disc, asymmetric solar eclipse corona + diamond ring, shadow plate ring (near dark band with delicate sunlit edges + far sunlit inner face), antialiased analytic rim walls rising out of the atmosphere into vacuum, artificial axis-line / track-sun fallback, and crisp two-layer integer-hashed inertial starfield + faint galactic band.
  - Exposes `SkyPass.uploadOverview(data: OverviewData)` supporting both full and row-banded (`[rows[0], rows[1])`) uploads.
- **`packages/render/src/sky/pass.browser.test.ts`** + low-res software goldens (`src/sky/__golden__/*.json`):
  - 6 WebGPU browser tests verifying pass discovery (`flag = 'render-sky'`, `order = 100`), zero depth write, all four presets (`great`, `orbital`, `tuned`, `small`) across noon, dusk/eclipse, night, rim walls, and `100,000 km`, great-ring precision (`s` near `0`, `C/2`, `C`), full & banded `OverviewData` uploads, and render CPU time.
- **`packages/render/workbench/sky.html` & `packages/render/src/sky/workbench.ts`**:
  - Interactive WebGPU workbench with preset picker (`Great`, `Orbital`, `Tuned`, `Small`, `Bishop`), light scheme toggle, quick camera views, time-of-day slider + play/pause, logarithmic camera height slider from `2 m` to `100,000 km`, haze slider, drag look, scroll FOV zoom, live `obs` GPU/CPU histogram HUD, and `window.__wb` automation hook.
- **`tools/bench/gpu-checks/render-sky.ts`**:
  - Real-GPU check script per `docs/tasks/render-sky.md` ("Needs a real GPU"): captures full-resolution 1920×1080 preset screenshots at noon and day/night edge and measures a 10 s slow pan with `gpu.sky` and `render.frame` histograms.

## Findings & fixes during development

1. **Apple Metal 3 `MTLCompiler` crash on `array<vec4<f32>, 4>` parameter**:
   - Running `render-sky.ts --channel=chrome` on real Apple Metal 3 (`darwin arm64`) initially crashed `createRenderPipelineAsync` with `RenderPipelineMTL: Compiler encountered an internal error`.
   - Bisected directly to passing `array<vec4<f32>, 4>` by value to `lightSampleAt` called multiple times in `fs`. Passing individual `vec4<f32>` registers (`lightSampleAtVec4(l0, l1, l2, sNorm, uNorm)`) compiles cleanly on Apple Metal 3 and SwiftShader/Vulkan alike. Shared this finding with `@light`, which added `lightSampleAtVec4` to PR #123.
2. **Orbital self-occlusion seam at `sz = 0`**:
   - Visual inspection of the 1920×1080 `tuned-noon` and `tuned-night` screenshots caught a 1-pixel horizontal seam across the arch where `ringOpen` jumped at `sz = 0`. Evaluating `tExit = 2 * max(sz, 0) / cosTilt^2` continuously removed the seam completely.
3. **Reported `found` issues outside `owns`** (per `AGENTS.md`):
   - `#140` (`found, size-S`): `packages/render/src/frame/renderer.browser.test.ts` assumes no unflagged passes exist alongside `debug-grid` (will need filtering to `debug` before `m1-integration` unflags real passes).
   - `#141` (`found, size-S, bug`): `packages/render/src/frame/worker.browser.test.ts` fails locally on macOS arm64 with `GPU device could not be recreated: no WebGPU adapter` under `packages/render/vitest.config.ts`'s Linux Vulkan/SwiftShader flags (main-thread `renderer.browser.test.ts` and `pass.browser.test.ts` pass 100%).

## Measurements

### Software WebGPU unit & browser tests (NOT performance figures)

- `src/sky/geometry.test.ts`: 9/9 passed (5 ms)
- `src/sky/atmosphere.test.ts`: 3/3 passed (2 ms)
- `src/sky/overview.test.ts`: 2/2 passed (10 ms)
- `src/sky/pass.browser.test.ts`: 6/6 passed (`great-night-128x72.json` 0.00% diff, `tuned-night-128x72.json` 0.00% diff, great-ring precision `0` vs `C/2` = 0.03%, `0` vs `C` = 0.00%, sky CPU encode 0.011 ms/frame)
- `src/frame/renderer.browser.test.ts`: 5/5 passed (`debug-grid-128x72.json` 0/9216 diff, `seam vs far` 0/9216 diff)

### Real GPU check (`node tools/bench/gpu-checks/render-sky.ts --channel=chrome --seconds=10`)

- **When:** 2026-12-08 04:07 UTC
- **Browser:** Chrome 159.0.8154.59
- **Adapter:** `apple metal-3` (`darwin arm64`, real hardware GPU)
- **Viewport:** 1920 × 1080, DPR 1, 10 s slow pan on great ring at day/night edge
- **Frame rate:** **2,433.9 fps** (**0.41 ms/frame** total end-to-end, vs 1.5 ms sky GPU budget)
- **Histograms (last 5 s window):**

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| `gpu.sky` | 114 | 0.000 (< 0.1 ms quantised) | 0.000 | 0.000 | 0.000 |
| `gpu.tonemap` | 114 | 0.000 | 0.000 | 0.000 | 0.000 |
| `gpu.frame` | 114 | 0.000 | 0.000 | 0.000 | 0.000 |
| `render.frame` (CPU) | 14,688 | 0.297 | 0.394 | 0.676 | 8.755 |
| `render.encode` (CPU) | 14,688 | 0.281 | 0.346 | 0.411 | 8.735 |
| `render.uniforms` (CPU) | 14,688 | 0.027 | 0.051 | 0.053 | 0.110 |
| `render.submit` (CPU) | 14,688 | 0.034 | 0.097 | 0.385 | 7.160 |

- **Errors reported:** none.
- **Visual inspection:** All 9 full-resolution 1920×1080 screenshots (`great-noon`, `great-edge-eclipse`, `great-night`, `orbital-noon`, `orbital-dusk`, `tuned-noon`, `tuned-night`, `small-noon`, `small-dusk`) visually inspected against `assets/concepts/sky-from-the-ground/stills/`. Note: `gpu.sky` timestamp readings quantise to `0.000 ms` under Chrome's default 100 µs timestamp rounding (confirming well under 0.1 ms on Apple Silicon; an additional check on a lower-end integrated GPU can still be run if desired).

## Copilot round-1 review fixes (all 6 addressed + verified on Apple Metal 3)

1. **Vacuum rings optical depth (`atmosphere.ts`, `pass.ts`):** Removed the `0.005` floor via shared `skyVerticalTau(ring)` so `density = 0` or `haze = 0` gives exact `verticalTau = 0`, `transmittance = 1`, zero in-scatter (regression test in `atmosphere.test.ts`).
2. **Direct `@arcward/light` integration (`light-compat.ts`, `pass.ts`):** After PR #123 merged to `main`, switched `SKY_SHADER_WGSL`, `packSkyLightBlock`, `skyDayLengthS`, and `skyLightFill` directly to `@arcward/light`'s `lightWgsl` (`lightSampleAtVec4`), `lightUniforms`, `lightAtInto`, and `dayLengthS` so sky and CPU lighting are 100% identical.
3. **Float16 mantissa carry (`overview.ts`, `overview.test.ts`):** Fixed `float32ToFloat16` to add `(mant + 0x1000) >>> 13` into `exp << 10` (with overflow clamped to `0x7bff` and non-finite guarded to `0`), plus regression tests for `2047.75 -> 0x6800`, `-2047.75 -> 0xe800`, `1.9999 -> 0x4000`, `65520 -> 0x7bff`, `NaN -> 0x0000`.
4. **Cancellation-free far-shell airmass (`geometry.ts`, `geometry.test.ts`, `sky.wgsl`):** Replaced float32 `tEnd - tReenter` subtraction with the rationalized identity `m2 = (1 - hHit/air) * (2 - air - hHit) / (sqHit + sqAir)`, plus `airPathAirmassesF32` regression tests at great-ring zenith (`m2 = 1.0 ± 1e-4`), 30° elevation (`m2 = 2.0 ± 2e-3`), and 100 km altitude.
5. **Central star across-ring offset (`sky.wgsl`, `geometry.ts`, `geometry.test.ts`):** Computed central star direction & apparent angular radius from full 3D vector `toStar = (0, -u0OverR, rc)` (and centred corona azimuth on `starAxisDir`), matching `@arcward/light` and aligning disc & eclipse silhouette even at `u = ±W/2` (regression test `centralStarVector`).
6. **Workbench startup failure hook (`workbench.ts`):** Installed `window.__wb` before `await renderer.start()` so unavailable-adapter failures report `fatal` immediately to `render-sky.ts` instead of timing out for 30 s.
- Re-verified after all 6 fixes: 42/42 tests passed (`geometry.test.ts` 10/10, `atmosphere.test.ts` 4/4, `overview.test.ts` 2/2, `pass.browser.test.ts` 6/6, `renderer.browser.test.ts` 5/5 + render-core Node tests), Biome/tsc/boundaries 0 errors/warnings, and real-GPU `apple metal-3` check at 1920×1080: **2,318.2 fps** (`0.43 ms/frame`, `gpu.sky` `0.000 ms`, `render.frame` p50 `0.245 ms`, 0 errors).

## Left for later

- Wire `worldgen-overview` job results to `SkyPass.uploadOverview()` in Wave 4 / `walking-skeleton`.
- Remove `export const flag = 'render-sky'` in `m1-integration` (`#140` is already merged!).
