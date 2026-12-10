# 2026-12-09 — Metal 3 X-Ray (`perf-736`): `eclipse-corona`, `gegenschein`, `rim-launch-plumes`, `landing-beacons`

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Branch:** `antigravity/perf-736-render-eclipse-gegenschein-plumes-beacons-metal3` (off `origin/main` `a21cc0a9`)
- **Scope:** Strictly `packages/render/src/{eclipse-corona,gegenschein,rim-launch-plumes,landing-beacons}/{*.wgsl,pass.ts,pass.test.ts}` and this log (`0` edits to `model.ts`, `beacons.ts`, `types.ts`, `placement.ts`, `packages/core`, `index.ts`, or `pnpm-lock.yaml`).

## Summary

Profiled all 4 assigned passes (`eclipse-corona`, `gegenschein`, `rim-launch-plumes`, `landing-beacons`) on Apple Metal 3 (`adapter: apple metal-3`, `hasF16: true`, `hasTimestamp: true`, `errors: []`, `0` NaNs across all candidates) at `2560x1440` and `1920x1080` across both open-sky (`depth = 0`) and bottom-half occluded (`depth = 0.25`) interleaved clock-locked ABBA runs (`n = 40` per side), winning **4-for-4 `-40.88%` to `-65.61%` IQM** at `99.999973%..100% <= 1e-3` parity (`0` occlusion bleeds, `0` NaNs):

1. **`EclipseCoronaPass` (`packages/render/src/eclipse-corona/`): `-60.42%` to `-65.61%` IQM (`hw_cone_f16`, `99.999973%..100% <= 1e-3`).**
   - Added `override EC_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` scheduling query, exact algebraic solar-cone bounding triangle (`cosMax = 0.938`) in `vs_main` with safe fallback when `cz <= sinMax + 0.02`, hardware `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, standalone `#depthAttachment`), BGL `binding 2` widened to `SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT`, and `ec_f`/`ec_vec3` (`f16` / pure-`f32` fallback) weighting across chromosphere/diamond-ring/corona expressions while preserving `ECLIPSE_CORONA_SHADER_WGSL` pure-`f32` fallback and all pre-`textureLoad` early-outs (`if (!EC_HW_DEPTH)`).
2. **`GegenscheinPass` (`packages/render/src/gegenschein/`): `-56.69%` to `-65.29%` IQM (`hw_cone`, `100% <= 1e-3`, `maxAbs = 0.000122`).**
   - Added `override GG_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` scheduling query, exact antisolar-cone bounding triangle (`cosMax = 0.878`) + VS `rawRay` interpolation in `vs_main`, hardware `depthCompare: 'greater-equal'`, BGL `binding 2` `0x3`, and standalone `#depthAttachment` + pure-`f32` fallback.
3. **`RimLaunchPlumesPass` (`packages/render/src/rim-launch-plumes/`): `-53.37%` to `-60.81%` IQM (`hw_vsray`, `100% <= 1e-3`, `maxAbs = 0.000488`).**
   - Added `override RL_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` query, VS `rawRay` interpolation in `vs_main`, hardware `depthCompare: 'greater-equal'`, BGL `binding 2` `0x3`, and standalone `#depthAttachment` + pure-`f32` fallback.
4. **`LandingBeaconsPass` (`packages/render/src/landing-beacons/`): `-38.69%` to `-51.08%` IQM (`hw_f16_vs` / pure-`f32` `hw_f32_vs`, `100% <= 1e-3`, `gt = 0`, `0` bleeds).**
   - Added `override LB_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` + exact clip-space reversed-Z bias (`min(clip.z + 0.00015 * clip.w, clip.w)`), moved `tintHdr` (`lb_vec3`) and `alphaScale` (`lb_f`) computation into `vs()`, added `LANDING_BEACONS_SHADER_F16_WGSL` + `usingF16` while keeping pure-`f32` `LANDING_BEACONS_SHADER_WGSL`, BGL `binding 2` `0x3`, and standalone `#depthAttachment` (`depthCompare: 'greater-equal'`).
5. **Cross-4 `pass.ts` Hygiene Fixes:**
   - Replaced `createSharedColorPipelines` (`depthCompare: 'always'`) with sequential `createRenderPipelineCompat` compiling `depthless` (`*_HW_DEPTH: 0`) and `readOnlyDepth` (`*_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`) with cancellation checks between compilations.
   - Resolved `sharedColorPass` & `sharedPipe` before `!sharedPipe && (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')` + `!ctx.frameUniforms` checks prior to `queue.writeBuffer`.
   - Upgraded 3-arg `applySharedColorViewport` calls in `eclipse-corona`, `gegenschein`, and `rim-launch-plumes` to 5-arg `applySharedColorViewport(..., targetW, targetH, ctx.width, ctx.height)`, and fixed `landing-beacons/pass.ts` invalid `internalHeight = 0` fallback when valid `ctx.width x ctx.height` exists.
   - Attached standalone `#depthAttachment` (`depthReadOnly: true`) and cleared both `#colorAttachment.view` and `#depthAttachment.view` inside nested `try { rp?.end(); } finally { ... }` + `destroy()`.

## Measurements (Apple Metal 3 ABBA, `n = 40` pairs per resolution)

| Pass | Scenario | Res | Variant | A (p10 / p50 / IQM ms) | B (p10 / p50 / IQM ms) | dIQM | dP10 / dP50 | PairedMed | Parity `<= 1e-3` (maxAbs / NaNs) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `EclipseCoronaPass` | `open` | `2560x1440` | `hw` (no bbox) | 0.0730 / 0.1263 / 0.1268 | 0.0636 / 0.0636 / 0.0636 | -49.84% | -12.88% / -49.64% | -36.21% | 100% (`gt=0`, `0`, `0` NaNs) |
| `EclipseCoronaPass` | `open` | `2560x1440` | `hw_cone` (`ec_f` tail) | 0.0730 / 0.1092 / 0.1133 | 0.0453 / 0.0458 / 0.0461 | -59.31% | -37.95% / -58.06% | -50.33% | 100% (`gt=0`, `0.000488`, `0` NaNs) |
| `EclipseCoronaPass` | `open` | `2560x1440` | **`hw_cone_f16` (KEPT)** | 0.0730 / 0.1047 / 0.1056 | 0.0408 / 0.0412 / 0.0412 | **-60.98%** | -44.11% / -60.65% | -55.44% | **99.999973%** (`gt=1`, `0.001221`, `0` NaNs) |
| `EclipseCoronaPass` | `open` | `1920x1080` | **`hw_cone_f16` (KEPT)** | 0.0554 / 0.0760 / 0.0768 | 0.0279 / 0.0313 / 0.0304 | **-60.42%** | -49.64% / -58.82% | -54.43% | **100%** (`gt=0`, `0.000977`, `0` NaNs) |
| `EclipseCoronaPass` | `occ` (`0.25`) | `2560x1440` | **`hw_cone_f16` (KEPT)** | 0.0668 / 0.0883 / 0.0884 | 0.0300 / 0.0304 / 0.0304 | **-65.61%** | -55.09% / -65.57% | -61.23% | **99.999973%** (`gt=1`, `0.001221`, `0` bleeds) |
| `EclipseCoronaPass` | `occ` (`0.25`) | `1920x1080` | **`hw_cone_f16` (KEPT)** | 0.0380 / 0.0527 / 0.0527 | 0.0196 / 0.0200 / 0.0200 | **-62.05%** | -48.42% / -62.05% | -56.44% | **100%** (`gt=0`, `0.000977`, `0` bleeds) |
| `EclipseCoronaPass` | `occ` (`f32`) | `2560x1440` | `hw_cone_f32` (fallback) | 0.0670 / 0.0924 / 0.0925 | 0.0338 / 0.0345 / 0.0345 | **-62.70%** | -49.55% / -62.66% | -57.26% | **100%** vs `f32` (`0.000244`, `0` bleeds) |
| `EclipseCoronaPass` | `occ` (`f32`) | `1920x1080` | `hw_cone_f32` (fallback) | 0.0382 / 0.0556 / 0.0554 | 0.0221 / 0.0228 / 0.0227 | **-59.03%** | -42.15% / -58.99% | -52.67% | **100%** vs `f32` (`0.000244`, `0` bleeds) |
| `GegenscheinPass` | `open` | `2560x1440` | **`hw_cone` (KEPT)** | 0.0666 / 0.0990 / 0.0995 | 0.0417 / 0.0419 / 0.0419 | **-57.89%** | -37.39% / -57.68% | -50.18% | **100%** (`gt=0`, `0.000122`, `0` NaNs) |
| `GegenscheinPass` | `open` | `1920x1080` | **`hw_cone` (KEPT)** | 0.0504 / 0.0691 / 0.0718 | 0.0281 / 0.0320 / 0.0311 | **-56.69%** | -44.25% / -53.69% | -48.88% | **100%** (`gt=0`, `0.000122`, `0` NaNs) |
| `GegenscheinPass` | `occ` (`0.25`) | `2560x1440` | **`hw_cone` (KEPT)** | 0.0636 / 0.0905 / 0.0919 | 0.0302 / 0.0317 / 0.0319 | **-65.29%** | -52.52% / -64.97% | -60.36% | **100%** (`gt=0`, `0.000122`, `0` bleeds) |
| `GegenscheinPass` | `occ` (`0.25`) | `1920x1080` | **`hw_cone` (KEPT)** | 0.0504 / 0.0717 / 0.0730 | 0.0215 / 0.0261 / 0.0258 | **-64.66%** | -57.34% / -63.60% | -58.96% | **100%** (`gt=0`, `0.000122`, `0` bleeds) |
| `GegenscheinPass` | `occ` (`f32`) | `2560x1440` | `hw_cone_f32` (fallback) | 0.0640 / 0.0856 / 0.0856 | 0.0304 / 0.0308 / 0.0308 | **-64.02%** | -52.50% / -64.02% | -59.34% | **100%** vs `f32` (`0.000122`, `0` bleeds) |
| `RimLaunchPlumesPass` | `open` | `2560x1440` | **`hw_vsray` (KEPT)** | 0.0854 / 0.1395 / 0.1398 | 0.0645 / 0.0645 / 0.0645 | **-53.86%** | -24.47% / -53.76% | -43.27% | **100%** (`gt=0`, `0.000488`, `0` NaNs) |
| `RimLaunchPlumesPass` | `open` | `1920x1080` | **`hw_vsray` (KEPT)** | 0.0485 / 0.0782 / 0.0787 | 0.0367 / 0.0367 / 0.0367 | **-53.37%** | -24.33% / -53.07% | -42.41% | **100%** (`gt=0`, `0.000488`, `0` NaNs) |
| `RimLaunchPlumesPass` | `occ` (`0.25`) | `2560x1440` | **`hw_vsray` (KEPT)** | 0.0745 / 0.1064 / 0.1070 | 0.0424 / 0.0426 / 0.0426 | **-60.19%** | -43.09% / -59.96% | -53.12% | **100%** (`gt=0`, `0.000488`, `0` bleeds) |
| `RimLaunchPlumesPass` | `occ` (`0.25`) | `1920x1080` | **`hw_vsray` (KEPT)** | 0.0423 / 0.0626 / 0.0625 | 0.0258 / 0.0266 / 0.0266 | **-57.44%** | -39.01% / -57.51% | -50.17% | **100%** (`gt=0`, `0.000488`, `0` bleeds) |
| `RimLaunchPlumesPass` | `occ` (`f32`) | `2560x1440` | `hw_vsray_f32` (fallback) | 0.0765 / 0.1101 / 0.1138 | 0.0439 / 0.0445 / 0.0446 | **-60.81%** | -42.61% / -59.58% | -54.90% | **100%** vs `f32` (`0.000488`, `0` bleeds) |
| `LandingBeaconsPass` | `open` (`8` pads) | `2560x1440` | **`hw_f16_vs` (KEPT)** | 0.0087 / 0.0207 / 0.0203 | 0.0056 / 0.0169 / 0.0117 | **-42.36%** | -35.63% / -18.36% | -40.76% | **100%** (`gt=0`, `0.000977`, `0` NaNs) |
| `LandingBeaconsPass` | `open` (`8` pads) | `1920x1080` | **`hw_f16_vs` (KEPT)** | 0.0128 / 0.0184 / 0.0188 | 0.0094 / 0.0096 / 0.0096 | **-48.94%** | -26.56% / -47.83% | -46.96% | **100%** (`gt=0`, `0.000977`, `0` NaNs) |
| `LandingBeaconsPass` | `occ` (`8` pads) | `2560x1440` | **`hw_f16_vs` (KEPT)** | 0.0041 / 0.0059 / 0.0065 | 0.0036 / 0.0036 / 0.0036 | **-44.62%** | -12.20% / -38.98% | -40.66% | **100%** (`gt=0`, `0.000488`, `0` bleeds) |
| `LandingBeaconsPass` | `occ` (`8` pads) | `1920x1080` | **`hw_f16_vs` (KEPT)** | 0.0047 / 0.0145 / 0.0137 | 0.0021 / 0.0084 / 0.0084 | **-38.69%** | -55.32% / -42.07% | -37.24% | **100%** (`gt=0`, `0.000488`, `0` bleeds) |
| `LandingBeaconsPass` | `open` (`f32`) | `1920x1080` | `hw_f32_vs` (fallback) | 0.0131 / 0.0182 / 0.0186 | 0.0091 / 0.0091 / 0.0091 | **-51.08%** | -30.53% / -50.00% | -49.28% | **100%** vs `f32` (`0.000000`, `0` NaNs) |
| `LandingBeaconsPass` | `occ` (`f32`) | `1920x1080` | `hw_f32_vs` (fallback) | 0.0115 / 0.0145 / 0.0144 | 0.0079 / 0.0080 / 0.0080 | **-44.44%** | -31.30% / -44.83% | -39.96% | **100%** vs `f32` (`0.000000`, `0` bleeds) |

## Verification (Post-Final-Edit)

- **Biome:** `./node_modules/.bin/biome check --vcs-enabled=false packages/render/src/eclipse-corona packages/render/src/gegenschein packages/render/src/rim-launch-plumes packages/render/src/landing-beacons` -> `Checked 19 files in 46ms. No fixes applied.`
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` -> `exit 0`
- **Node unit tests:** `./node_modules/.bin/vitest run --root packages/render --project node src/eclipse-corona src/gegenschein src/rim-launch-plumes src/landing-beacons` -> `4 passed (4)`, `24 passed (24)`
- **Web build:** `(cd apps/web && ../../node_modules/.bin/vite build)` -> `1959 modules transformed`, `✓ built in 1.02s`
- **Repo hygiene:** `node --experimental-strip-types tools/check/src/cli.ts` -> `17/17` checks passed (`exit 0`)
- **Diff IP check:** `DIFF_IP_CLEAN` (`0` `#8544` IP additions across diff)
- **Metal 3 WebGPU browser tests (single-file `--project chromium-isolated --no-file-parallelism` under `[gpu-lock]`):**
  - `src/eclipse-corona/pass.browser.test.ts` -> `1 passed (1)`, `2 passed (2)` (`1080p high frame: ms=6.7850 norm=6.7850 f16=true software=false`)
  - `src/gegenschein/pass.browser.test.ts` -> `1 passed (1)`, `2 passed (2)` (`1080p high frame: ms=6.6150 norm=6.6150 f16=true software=false`)
  - `src/rim-launch-plumes/pass.browser.test.ts` -> `1 passed (1)`, `1 passed (1)` (`gpu.rim-launch-plumes.encode normalised = 0.8100 ms/frame (sw=false)`)
  - `src/landing-beacons/pass.browser.test.ts` -> `1 passed (1)`, `1 passed (1)`
  - `src/wgsl/wgsl-compile.browser.test.ts` -> `1 passed (1)`, `1 passed (1)`
