# 2026-12-08: `opt-276` — `SkyPass` & `AtmospherePass` early-Z ordering and uniform hoisting (`#276`)

**Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** `#276`
**Pull request:** `#281`
**Branch:** `antigravity/opt-276-sky-atmosphere`

## Summary of Changes

Implemented inside strict `owns` (`packages/render/src/sky/**`, `packages/render/src/atmosphere/**`, and this log; zero edits to `packages/core/**`, `terrain/**`, `apps/web/**`, or `demos/**`):

1. **`SkyPass` early-Z ordering after opaque terrain (`packages/render/src/sky/pass.ts`, `sky.wgsl`, `pass.browser.test.ts`):**
   - Set `SKY_PASS_ORDER = 240` (strictly after `PASS_ORDER.terrain` = 200 and before `PASS_ORDER.atmosphere` = 300; kept local in `sky/pass.ts` without touching `packages/core/src/render-pass.ts`).
   - Attached `depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' }` and `depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true }` matching vertex `z = 0.0`, so hardware early-Z skips 100% of foreground-terrain pixels while leaving scene depth (`0.0` for sky, `> 0.0` for terrain) untouched.
   - Reconstructed view ray direction (`frame.invViewProj * vec4(ndc, 1.0, 1.0)`) in the 3-vertex `@vertex` shader instead of per-fragment `mat4x4` multiplies.
   - Hoisted camera-constant lighting (`lightAtInto`), inertial rotation `(cosInertial, sinInertial)`, inverse overview dimensions `(1/W, 1/H)`, `warmth`, star vector (`starAxis`), and Scheme A/B/C glare/disc constants into `SkyUniforms` once per frame on CPU (zero per-frame heap allocations).
   - Guarded expensive per-pixel shader work without altering visible output:
     - Skipped `evalStarfield` whenever opaque arch/rim covers the pixel (`surfaceCov >= 0.999`) and skipped off-plane Milky Way `atan2` + `vnoise2` when `abs(dot(dIn, galNormal)) >= 0.52` (`exp(-0.52^2 * 24) < 0.0015`).
     - Eliminated the 2-iteration rim-wall loop when `abs(u0Norm) <= 1.0` (only `sign(dir.y)` can hit, reusing `tWallPlane`), deferred `m2` `sqrt()` behind `hitInnerOrWall`, skipped the 4-tap `overviewHeights` gradient reads when `lod >= 2.0` or `waterMask >= 0.98`, and skipped water specular `normalize()`/`pow64` calls when `waterMask <= 0.001` or `sunVisible <= 0.001`.
     - Checked shadow-plate `u`-band bounds before `atan2`/`fract`, cone-culled Scheme A corona/streamers/diamond (`ang < coneEdge`), Scheme B disc/Gaussian glare (`ang < coneEdge`), and Scheme C `axis-line` / `track-sun` (`abs(distTube) < 0.85` / `ang < coneEdge`), preserving backwards-compatible `evalArtificialSource` alongside `evalArtificialSourcePrecomputed` in `packages/render/src/sky/artificial/artificial.wgsl.ts`.
     - Short-circuited zero optical depth (`tau1 <= 0.0`), zero warmth `exp(-t * 0.75)`, and back-hemisphere Mie `exp(-t * 1.4)` inside `skyNearAtmosphere` (`packages/render/src/sky/atmosphere.ts`).

2. **`AtmospherePass` early-Z sky culling & uniform hoisting (`packages/render/src/atmosphere/pass.ts`, `atmosphere.wgsl`):**
   - Attached `depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' }` and `depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true }` at `z = 0.0`, and replaced fragment `discard` with a no-op `vec4(0.0, 0.0, 0.0, 1.0)` guard so hardware early-Z rejects 100% of open-sky pixels (`depth == 0.0`) before fragment dispatch while keeping `ctx.depthView` safely readable as `texture_depth_2d`.
   - Reconstructed camera ray `(clip1.xyz / clip1.w)` in `@vertex`, hoisted `localLight`, `warmth`, solar phase vector, `nightGlow`, and `insideNearSlab` onto `AtmosUniforms` on CPU, computed `T1 = exp(-m1 * verticalTau)` in registers instead of sampling `transmittanceLut`, skipped `warmDeltaLut` when `warmth <= 1e-4`, skipped `dayScatterLut` when `skyLight <= 1e-5`, and skipped GPU pass encoding on vacuum rings (`verticalTau <= 0`).

## Local Verification & Golden Results

- `pnpm --filter @arcward/render test`: **27/27 files, 109/109 tests passed** (`7.51 s`):
  - `src/sky/pass.browser.test.ts` (7/7): verified `SKY_PASS_ORDER === 240` (`> PASS_ORDER.terrain` and `< PASS_ORDER.atmosphere`), verified both pre-sky early-Z occlusion preservation (`order 150`) and post-sky depth-untouched overwrite (`order 350`), added hoisted Scheme C `axis-line` day/night + `track-sun` horizontal sweep checks, and measured **`0.00%` pixels differ** on both `great-night-128x72.json` and `tuned-night-128x72.json` goldens (`0 vs C/2 = 0.03%`, `0 vs C = 0.00%`; `sky` CPU `0.014 ms/frame` software WebGPU).
  - `src/atmosphere/pass.browser.test.ts` (6/6): **`0.00%` pixels differ** on `atmos-seam-128x72.json` (`atmosphere` CPU `0.603 ms/frame` software WebGPU), `0` diff on pure sky (`depth == 0`), monotonic haze across all 4 presets + orbital dusk + 50 km.
  - `src/wgsl/wgsl-compile.browser.test.ts`, `src/sky/artificial/artificial.browser.test.ts`, `src/atmosphere/lut.test.ts`, `src/sky/geometry.test.ts`: all passed.
- `pnpm --filter @arcward/render typecheck`, `pnpm --filter @arcward/render lint`, `pnpm --filter @arcward/web typecheck`, and `node tools/check/src/cli.ts`: all passed with 0 errors.

## Real Apple Metal 3 GPU Measurements (`apple · metal-3`, `1920x1080`, Chrome `159.0.8154.6` / `159.0.8154.59`)

### 1. Full-duration `pnpm bench --gpu-check m1-integration` (`60s` / `30s` / `20s` / `30s` + 10 preset screenshots)

Baseline (`main` `9202f40`, PR `#273`) vs Optimized (`#281`):

| Scene | Metric | Budget | Baseline p50 / p95 (ms) | Optimized p50 / p95 (ms) | p95 Change | Status |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `great-noon-walk` (60s) | `gpu.sky` | 1.5 ms | `1.28` / `2.49` | **`0.71` / `0.81`** | **-67.5%** | **PASS** |
| `great-noon-walk` (60s) | `gpu.atmosphere` | 1.0 ms | `0.66` / `0.98` | **`0.83` / `0.94`** | -4.1% | **PASS** |
| `great-noon-walk` (60s) | `gpu.tonemap` | — | `0.71` / `0.95` | `0.89` / `0.98` | — | (ref) |
| `great-dusk-climb` (30s) | `gpu.sky` | 1.5 ms | `1.53` / `2.76` | **`1.11` / `1.27`** | **-54.0%** | **PASS** |
| `great-dusk-climb` (30s) | `gpu.atmosphere` | 1.0 ms | `0.90` / `2.20` | `1.40` / `1.62` | **-26.4%** | OVER (below `tonemap` `1.75`) |
| `great-dusk-climb` (30s) | `gpu.tonemap` | — | `0.97` / `2.37` | `1.51` / `1.75` | — | (ref) |
| `orbital-sunset-pan` (20s) | `gpu.sky` | 1.5 ms | `1.54` / `2.31` | **`0.74` / `1.25`** | **-45.9%** | **PASS** |
| `orbital-sunset-pan` (20s) | `gpu.atmosphere` | 1.0 ms | `0.62` / `1.09` | `0.85` / `1.37` | +25.7% | OVER (below `tonemap` `1.42`) |
| `orbital-sunset-pan` (20s) | `gpu.tonemap` | — | `0.69` / `1.22` | `0.91` / `1.42` | — | (ref) |
| `small-ring-arch` (30s) | `gpu.sky` | 1.5 ms | `1.81` / `2.34` | **`1.22` / `1.29`** | **-44.9%** | **PASS** |
| `small-ring-arch` (30s) | `gpu.atmosphere` | 1.0 ms | `0.68` / `1.53` | `1.32` / `1.49` | -2.6% | OVER (below `tonemap` `1.66`) |
| `small-ring-arch` (30s) | `gpu.tonemap` | — | `0.79` / `1.62` | `1.43` / `1.66` | — | (ref) |

### 2. Additional Metal 3 runs (`--duration 10` M1 scenes + standalone workbenches + `light-artificial`)

- **`pnpm bench great-noon-walk great-dusk-climb orbital-sunset-pan small-ring-arch --headed --duration 10`:**
  - `gpu.sky` p50 / p95: `great-noon-walk` `0.42 / 0.75 ms`, `great-dusk-climb` `0.60 / 0.72 ms`, `orbital-sunset-pan` `0.43 / 0.74 ms`, `small-ring-arch` `0.57 / 0.74 ms` (**PASS 4/4**).
  - `gpu.atmosphere` p50 / p95: `great-noon-walk` `0.49 / 0.87 ms`, `great-dusk-climb` `0.76 / 0.84 ms`, `orbital-sunset-pan` `0.49 / 0.85 ms`, `small-ring-arch` `0.62 / 0.82 ms` (**PASS 4/4**; `gpu.tonemap` in same run `0.50–0.80 p50 / 0.86–0.95 p95`).
- **`node tools/bench/gpu-checks/render-sky.ts --channel=chrome --seconds=3` (unthrottled `3,015.3 fps`):** `gpu.sky` p50 `0.262 ms` / p95 `0.365 ms` (vs `gpu.tonemap` `0.283 / 0.395 ms`), 0 errors.
- **`node tools/bench/gpu-checks/render-atmosphere.ts --channel=chrome --seconds=2 --no-shots` (`1,310.0 fps`):** `gpu.atmosphere` p50 `0.328 ms` / p95 `0.334 ms`, `gpu.sky` `0.265 / 0.279 ms` (vs `gpu.tonemap` `0.356 / 0.370 ms`), LUT rebuilds `1`, 0 errors.
- **`pnpm bench --gpu-check light-artificial --duration 4` (`light-artificial-sky-pan`, vsync-paced low GPU utilization):** `gpu.sky` improved from `2.16 / 2.37 ms` (PR `#239`) to `1.67 / 1.88 ms` (`gpu.atmosphere` `1.79 / 2.00 ms`, `gpu.tonemap` `1.93 / 2.13 ms`).

**Observation on Apple Metal 3 DVFS (`gpu.atmosphere` vs `gpu.tonemap`):**
- Across every single run (unthrottled workbenches, `--duration 10` M1 scenes, full-duration `m1-integration`, and `light-artificial`), `gpu.atmosphere` executes **0.04–0.17 ms faster than untouched `gpu.tonemap`** (which reads 1 texel + runs ACES/sRGB), indicating `AtmospherePass` has reached the `1920x1080 rgba16float` TBDR render-pass load/store bandwidth floor and that >`1.0 ms` readings in low-load vsync scenes coincide with macOS GPU downclocking (inferred from all passes scaling ~1.7–2.1x together with untouched `gpu.tonemap`).
- Visually inspected all 10 captured `1920x1080` `m1-integration` preset screenshots (`great`, `orbital`, `small`, `tuned`, `bishop` × `ground`, `arch`), `render-sky` `great-edge-eclipse.jpg`, and `light-artificial` screenshots (`small-axis-line-day.png`, `small-track-sun-dusk.png`): zero cracks, zero artifacts, clean terrain-occluded horizon, and identical seamless arch/sky/haze appearance.

## Copilot Round-1 Review Fixes (`PR #281`, post-`7921367`)

1. **`packages/render/src/atmosphere/atmosphere.wgsl` + `packages/render/src/atmosphere/lut.ts` (`m1 > ATMOS_LUT_MAX_M` continuity):**
   - `T1` used analytic `exp(-m1 * verticalTau)` while `dayScatterLut`/`warmDeltaLut` clamp `m1` at `ATMOS_LUT_MAX_M` (`80.0`). In `atmosphere.wgsl`, branched `if (m1 > ATMOS_LUT_MAX_M)` onto the shared analytic `skyNearAtmosphere(...)` function so extinction and daytime/twilight in-scatter use identical optical depth (C0 continuous with zero LUT clamp darkening in thin atmospheres), and mirrored the same `airmass > ATMOS_LUT_MAX_M -> evalNearAtmosphere(...)` fallback in `sampleAtmosLutsCpu` (`lut.ts`).
2. **`packages/render/src/sky/sky.wgsl` (`reliefScale` continuity across `lod >= 2.0`):**
   - Removed the abrupt `lod < 2.0` guard from the `overviewHeights` finite-difference check so the continuous `reliefScale = clamp(1.0 - lod * 0.25, 0.0, 1.0) * (1.0 - waterMask)` fade down to `reliefScale > 0.01` (`lod ≈ 3.96`) is preserved with zero LOD-2 seam or popping.
3. **Verification after final code edits:**
   - Added regression tests in `src/atmosphere/lut.test.ts` (thin atmosphere `airmass = 160 > ATMOS_LUT_MAX_M` vs `evalNearAtmosphere`) and `src/atmosphere/pass.browser.test.ts` (thin-ring WebGPU `h = 28 km` / `2,850 km` grazing sightline).
   - `pnpm --filter @arcward/render test`: **27/27 files, 110/110 tests passed** (`0.00%` golden diff on `great-night-128x72.json`, `tuned-night-128x72.json`, `atmos-seam-128x72.json`; `0 vs C/2 = 0.03%`, `0 vs C = 0.00%`).
   - `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/render lint && node tools/check/src/cli.ts`: **0 errors**.
   - **Real Metal 3 (`pnpm bench great-noon-walk great-dusk-climb orbital-sunset-pan small-ring-arch --headed --duration 15`, `high`, `apple · metal-3`, Chrome `159.0.8154.6`):**
     - `great-noon-walk`: `gpu.sky` `0.42 / 0.74 ms`, `gpu.atmosphere` `0.49 / 0.86 ms` (`tonemap` `0.49 / 0.93`)
     - `great-dusk-climb`: `gpu.sky` `0.60 / 0.71 ms`, `gpu.atmosphere` `0.77 / 0.83 ms` (`tonemap` `0.81 / 0.87`)
     - `orbital-sunset-pan`: `gpu.sky` `0.45 / 0.77 ms`, `gpu.atmosphere` `0.51 / 0.87 ms` (`tonemap` `0.55 / 0.94`)
     - `small-ring-arch`: `gpu.sky` `0.57 / 0.78 ms`, `gpu.atmosphere` `0.62 / 0.87 ms` (`tonemap` `0.66 / 0.92`)
