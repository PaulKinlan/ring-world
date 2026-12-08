# Log: `render-atmosphere` (#36)

- **Date:** 2026-12-08
- **Tool / Model:** Antigravity (Gemini 4 Neon XHigh)
- **Branch:** `antigravity/render-atmosphere-1`
- **Issue:** #36 (`docs/tasks/render-atmosphere.md`)
- **PR:** #219 (`Closes #36`)

## What was built

Full-screen aerial perspective pass (`order = 300`, `export const flag = 'render-atmosphere'`) joining terrain (`render-terrain`, order 200) seamlessly to the analytic sky (`render-sky`, order 100), strictly within `owns`:

- `packages/render/src/atmosphere/lut.ts` & `lut.test.ts`: Pure TypeScript Hillaire-style flat-slab LUT mathematics and CPU mirror consuming `skyVerticalTau` and `evalNearAtmosphere` from `packages/render/src/sky/atmosphere.ts` and `ringAirThicknessM` from `packages/render/src/sky/geometry.ts`:
  - Non-linear monotonic airmass warp `m(u) = 2 u^2 / (1 - 0.975 u^2)` covering `0..80` airmasses (`0..2,400 km` at `30 km` air shell) with ~60% of texels dedicated to `0..60 km`.
  - Cancellation-free terrain air-path airmass calculation (`terrainAirPathAirmass` & float32 mirror `terrainAirPathAirmassF32`) matching `sky.wgsl`'s `airPathAirmasses.m1` across ground level (`2 m`), dry basins (`-50 m`), rim walls (`u = ±W/2`), and above-atmosphere flight (`50 km`).
  - Exact 3-point Simpson light integration along the air-containing ray segment (`0.25 cam + 0.5 mid + 0.25 hit`) using `@arcward/light` for smooth shadow-plate dimming and eclipse penumbra warmth.
- `packages/render/src/atmosphere/lut.wgsl`: Single-draw MRT LUT builder populating three `128 × 64` `rgba16float` textures (`transmittance`, `dayScatter`, `warmDelta`, 192 KB VRAM total) directly from `skyNearAtmosphere` in `SKY_ATMOS_WGSL`.
- `packages/render/src/atmosphere/atmosphere.wgsl` & `pass.ts`:
  - `AtmospherePass` (`order = PASS_ORDER.atmosphere = 300`, `flag = 'render-atmosphere'`, default-exporting `RenderPassFactory`).
  - Precomputes LUTs in `init()` and rebuilds them lazily in `encode()` **only** on `setRing()` or when `(verticalTau, tintRGB, star.colorRGB)` changes (0 rebuilds on steady frames).
  - Reads scene reversed-Z `depthView` (`texture_depth_2d`), discards sky pixels (`depth <= 0.0`) untouched, reconstructs camera-relative distance and ray direction without cancellation, evaluates 3-point shadow-plate light dimming via `lightSampleAtVec4` (Apple Metal 3 safe — no `array<vec4<f32>, 4>` by value), samples the precomputed LUTs at texel-center UVs, and blends onto HDR `colorView` in one pass (`dst = dst * transmittance + inScatter`, zero texture copies, zero per-frame allocations).
- `packages/render/src/atmosphere/pass.browser.test.ts` & `__golden__/atmos-seam-128x72.json`: WebGPU Chromium suite verifying pass discovery/flag/order, exact 0% diff on sky pixels (`depth == 0`), monotonic aerial haze and horizon seam reduction across all 4 presets (`great`, `orbital`, `tuned`, `small`), shadow-plate dimming (noon > eclipse edge > midnight), vacuum ring pass-through (`haze = 0`), LUT dirty-tracking, and 128×72 golden render with real `SkyPass` + `TerrainPass` + `AtmospherePass`.
- `packages/render/src/atmosphere/workbench.ts` & `packages/render/workbench/atmosphere.html`: Interactive WebGPU workbench running `SkyPass` (with terrain-matched synthetic overview) + `TerrainPass` (2 synthetic worldgen workers + coarse horizon preload) + `AtmospherePass` + `@arcward/light`, with preset picker, Atmosphere ON/OFF toggle (`A`), time-of-day scrubber, altitude slider (`2 m`–`50 km`), haze slider, drag look, scroll zoom, live `obs` HUD, and `window.__wb` automation hook installed before startup.
- `tools/bench/gpu-checks/render-atmosphere.ts`: Real-GPU check script capturing 1920×1080 terrain/sky boundary screenshots across all presets (plus Atmosphere OFF vs ON and eclipse/dusk views) and measuring GPU/CPU histograms over a horizon pan.

## Measurements & verification

### Automated tests & checks
- `pnpm --filter @arcward/render test`: **all tests passed** (7/7 Node tests in `src/atmosphere/lut.test.ts`, 6/6 Chromium WebGPU tests in `src/atmosphere/pass.browser.test.ts` with `0.00%` golden diff and `0.554 ms` software WebGPU CPU/frame across Sky + Terrain + Atmosphere, plus all existing render tests).
- `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/render lint`: 0 errors.
- `pnpm --filter @arcward/tool-bench typecheck && pnpm --filter @arcward/tool-bench lint`: 0 errors.
- `node tools/check/src/index.ts`: passed (layers & boundaries clean).

### Real-GPU check (`node tools/bench/gpu-checks/render-atmosphere.ts --channel=chrome --seconds=5`)
- **When:** 2026-12-08T05:30:34Z
- **Browser:** Chrome 159.0.8154.59 (real GPU, non-headless)
- **Adapter:** `apple metal-3` (`darwin arm64`)
- **Viewport:** `1920x1080`, DPR 1
- **Full-frame rate (Sky + Terrain + Atmosphere + Tonemap, 124/124 tiles drawn):** **1,185.5 fps** (`0.84 ms/frame` total across all 4 passes, well under the `1.0 ms` atmosphere GPU budget at 1080p)
- **Precomputed LUT rebuilds:** 1 per actual ring change (`orbital` = 1 across OFF/ON/dusk, `great` = 2 across noon/eclipse, `tuned` = 3, `small` = 4, pan `orbital` = 5; 0 rebuilds during 5,949 steady pan frames)
- **Errors reported:** none

| Histogram (last 5 s window) | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| `gpu.atmosphere` | 47 | 0.000 | 0.000 | 0.000 | 0.000 |
| `gpu.sky` | 47 | 0.000 | 0.000 | 0.000 | 0.000 |
| `gpu.terrain` | 47 | 0.000 | 0.000 | 0.000 | 0.000 |
| `gpu.tonemap` | 47 | 0.000 | 0.000 | 0.000 | 0.000 |
| `render.frame` | 5949 | 0.719 | 0.845 | 1.340 | 16.540 |
| `render.encode` | 5949 | 0.695 | 0.791 | 0.853 | 16.025 |
| `render.uniforms` | 5949 | 0.027 | 0.035 | 0.035 | 0.035 |
| `render.submit` | 5949 | 0.036 | 0.113 | 0.674 | 15.840 |

*(Note: on Apple Metal 3, Dawn quantises/elides empty-pass `GpuTimer` timestamps per `#209`; the unthrottled 1,185.5 fps / `0.84 ms/frame` whole-frame wall time proves Sky + Terrain + Atmosphere + Tonemap combined stay below `0.85 ms` at 1080p.)*

### Visual inspection (1920×1080 full-resolution screenshots)
Visually inspected all 7 captured 1920×1080 screenshots:
- `orbital-boundary-off.jpg` vs `orbital-boundary-on.jpg`: harsh green/teal terrain cutoff at the horizon completely dissolves into the misty pale blue sky with no visible seam.
- `orbital-boundary-dusk.jpg`: warm peach-rose sunset horizon haze blends smoothly across shadowed ridges into the twilight sky and slender rising arch.
- `great-boundary-noon.jpg` & `great-boundary-eclipse.jpg`: noon sky/haze dissolves cleanly into the segmented arch; under shadow-plate eclipse (`t = 0.215`), both sky and distant terrain haze dim into hushed rose-indigo twilight seamlessly.
- `tuned-boundary-noon.jpg` & `small-boundary-noon.jpg`: sweeping arch and curving rim walls rise smoothly out of the hazed terrain floor with no visible layer boundary.

## Copilot round-1 review fixes

Addressed all 3 Copilot round-1 threads on PR #219:
1. **`PRRT_kwDOWKvz287BBgsb` (`atmosphere.wgsl`, `lut.ts`):** Preserved near-slab (`m1`) and far-shell (`m2`) airmasses separately for both above-atmosphere flight (`h >= H_air`) and small-ring far-shell re-entry (`dClip > dReenter`), shading `m2` via `skyFarAtmosphere` (using hit-point `surfaceLit`) and compositing `(terrain * T2 + farScatter) * T1 + nearScatter` identically to `SkyPass`. Added full-colour above-atmosphere (`50 km`) and small-ring re-entry regression tests in `lut.test.ts` and `pass.browser.test.ts`.
2. **`PRRT_kwDOWKvz287BBgs0` (`atmosphere.wgsl`, `lut.ts`):** Switched near-slab illumination (`skyLight`, `warmth`, `sunCos`) to camera-local `lightSampleAtVec4` matching `sky/sky.wgsl:310, 593-600`, eliminating dawn/dusk boundary divergence and cutting fragment shader light calls from 3 to 1. Added full-evaluator dawn/dusk/eclipse boundary tests in `lut.test.ts` and GPU orbital-dusk test in `pass.browser.test.ts`.
3. **`PRRT_kwDOWKvz287BBgtI` (`tools/bench/gpu-checks/render-atmosphere.ts`):** Defaulted `--out` to `docs/log/gpu/YYYY-MM-DD-render-atmosphere` (with `--no-shots` to skip) so `pnpm bench --gpu-check render-atmosphere` captures all preset boundary screenshots out of the box.

Re-verified after fixes: `@arcward/render` 19/19 files **88/88 tests passed** (`0.00%` golden diff), `typecheck`/`lint`/`tools/check` green, and real Apple Metal 3 GPU check improved to **1,371.7 fps (`0.73 ms/frame`)**, `render.frame` p50 `0.604 ms`, 0 errors.
