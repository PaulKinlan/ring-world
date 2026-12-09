# Session Log: Metal 3 GPU Optimization for WingtipTrails, SkyFlocks, and HabitatLights

- **Date:** 2026-12-09
- **Agent:** `antigravity gemini-4-neon-high` (`render-post`)
- **Branch:** `antigravity/perf-736-render-wingtip-flocks-habitat-metal3`
- **Tracking:** `Refs #736, #2280`
- **Scope:** Strictly `packages/render/src/{wingtip-trails,sky-flocks,habitat-lights}/{*.wgsl,pass.ts,pass.test.ts}` plus this log (`0` edits to `placement.ts`, `mesh.ts`, `wasm/`, `packages/core`, `index.ts`, `public.ts`, or lockfiles).

## Summary of Changes

All three passes coalesce into `sharedColorPass` in production. Initial single-draw standalone pass profiling exposed the `rgba16float` + `depth32float` TBDR tile load/store floor (`~0.160 ms` at `2560x1440`, `~0.102 ms` at `1920x1080`), so coalesced shader cost was measured with interleaved clock-locked ABBA (`K=32` draws inside one timed render pass, with empty-pass floor subtracted for net per-draw cost) paired with exact 1-draw `rgba16float` pixel parity (`<= 1e-3`, `0` NaNs) in both `shader-f16` and pure-`f32` fallback.

1. **`WingtipTrailsPass` (`packages/render/src/wingtip-trails/{wingtip-trails.wgsl,pass.ts,pass.test.ts}`):**
   - Hoisted frame-uniform `sunlitCol` / `litCol` / affine curl-crest `rgb` and exact linear helical vortex wisp phases (`phaseA`, `phaseB`) into `vs`, eliminating the flat `curlInfo` varying and removing fragment-stage uniform reads (`binding 1` narrowed to `GPU_STAGE_VERTEX`).
   - Added `wtvec3` (`vec3<f16>` / `vec3<f32>`) alias and migrated fragment cross-section, along-trail envelope, vortex puff, and premultiplied alpha math to native `wtf16` / `wtvec3`.
   - Replaced all three `discard` branches with branchless `select(wtf16(0.0), alpha, valid)` returning premultiplied `vec4<f32>(0.0)` (an exact no-op under `one / one-minus-src-alpha` with `depthWriteEnabled: false`), re-enabling hardware TBDR Early-Z.
   - Pass hygiene: added `!ctx.frameUniforms` early guard and 5-arg `applySharedColorViewport(...)` on the standalone fallback inside nested `try/finally`.

2. **`SkyFlocksPass` (`packages/render/src/sky-flocks/{sky-flocks.wgsl,pass.ts,pass.test.ts}`):**
   - Removed unused `@location(2) camRelPos: vec3<f32>` varying and hoisted directional + backlit + hemispherical sky/ground lighting into `vsSkyBird` (mathematically equivalent for the flat-normal bird mesh with affine `wingMask`), shrinking `VOut` from 3 varyings down to a single 8-byte `@location(0) colorFade: sfvec4` and restricting `binding 0` (`frame`) to `GPUShaderStage.VERTEX`.
   - Added `override SF_ENABLE_DITHER: bool = true;` and compiled specialized opaque (`SF_ENABLE_DITHER: 0`, zero `discard`, hardware TBDR Early-Z active) and dither (`SF_ENABLE_DITHER: 1`, exact IGN screen-door fade) pipelines from the same shader module. `encode()` scans packed `distFade` across visible birds (`<= 384` floats, zero allocations) to bind the opaque pipeline whenever all visible birds are inside the crisp `< 1.6 km` band.
   - Pass hygiene: added `!ctx.frameUniforms` early guard and replaced duplicated viewport logic with 5-arg `applySharedColorViewport(...)` on both coalesced and standalone render passes inside nested `try/finally`.

3. **`HabitatLightsPass` (`packages/render/src/habitat-lights/{habitat-lights.wgsl,pass.ts,pass.test.ts}`):**
   - Added clip-space frustum culling in `vsHabitatLight` (`abs(centerClip.x/y) > centerClip.w * 1.16`).
   - Replaced `discard` in `fsHabitatLight` with `if (r2 >= hlf16(1.0)) { return vec4<f32>(0.0); }` (an exact no-op under additive `one / one`, alpha `zero / one`, `depthWriteEnabled: false`) so hardware TBDR Early-Z stays active, computing radial core and cubic halo falloff in native `hlf16` before `f32` HDR radiance scaling.
   - Pass hygiene: added `!ctx.frameUniforms` early guard and unified coalesced + standalone viewport/scissor setup on 5-arg `applySharedColorViewport(...)` inside nested `try/finally`.

## Real Apple Metal 3 Measurements

Measured via Playwright Chrome for Testing (`channel: 'chromium'`, `--enable-unsafe-webgpu`, `--enable-dawn-features=disable_timestamp_query_quantization`, `f16=true, sw=false, valErr=null`) comparing exact live branch WGSL against `origin/main` at `2560x1440` (`K=32` coalesced draws/pass, 8 interleaved ABBA rounds, 2 warmups, 1-draw `rgba16float` parity):

| Case | Raw (32x) Base -> New | Raw Delta | Net/Draw Base -> New | Net Delta | `<= 1e-3` Parity | `gt1e3` | `maxAbs` | NaNs | Active Px |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `WT_live_f16` (24 trails) | `0.6048 -> 0.5076 ms` | **`-16.07%`** | `0.0139 -> 0.0109 ms` | **`-21.84%`** | `99.9985%` | `56` | `0.002604` | `0` | `45,575` |
| `WT_live_f32` (fallback) | `0.5925 -> 0.5718 ms` | `-3.49%` | `0.0135 -> 0.0129 ms` | `-4.78%` | `100.0000%` | `0` | `0.000244` | `0` | `45,559` |
| `SF_dither_f16` (384 birds, mixed) | `1.1409 -> 1.0854 ms` | `-4.86%` | `0.0307 -> 0.0289 ms` | **`-5.65%`** | `100.0000%` | `0` | `0.000977` | `0` | `152,218` |
| `SF_opaque_f16` (384 birds, `<1.6km`) | `1.0998 -> 0.9503 ms` | **`-13.59%`** | `0.0294 -> 0.0247 ms` | **`-15.90%`** | `100.0000%` | `0` | `0.000977` | `0` | `153,190` |
| `SF_dither_f32` (fallback) | `1.1795 -> 1.1110 ms` | **`-5.80%`** | `0.0319 -> 0.0297 ms` | **`-6.71%`** | `100.0000%` | `0` | `0.000488` | `0` | `152,218` |
| `SF_opaque_f32` (fallback) | `1.1350 -> 0.9707 ms` | **`-14.47%`** | `0.0305 -> 0.0253 ms` | **`-16.85%`** | `100.0000%` | `0` | `0.000488` | `0` | `153,190` |
| `HL_live_f16` (512 lights) | `0.4654 -> 0.4439 ms` | `-4.62%` | `0.0095 -> 0.0089 ms` | **`-7.05%`** | `99.9960%` | `147` | `0.001953` | `0` | `31,672` |
| `HL_live_f32` (fallback) | `0.4673 -> 0.4471 ms` | `-4.32%` | `0.0096 -> 0.0090 ms` | **`-6.57%`** | `100.0000%` | `0` | `0.000000` | `0` | `31,666` |

Additional R2 Metal 3 views (`K=32` coalesced ABBA):
- `WingtipTrailsPass` `1440p occ50` (half-screen foreground occluder): `-13.28%` raw / `-22.88%` net (`99.9997% <= 1e-3`, `0` NaNs); `1080p open`: `-13.96%` raw / `-17.58%` net (`99.9986% <= 1e-3`, `0` NaNs).
- `HabitatLightsPass` `1080p` (`512` lights): `-4.28%` raw / `-5.47%` net (`99.9947% <= 1e-3`, `0` NaNs).

## Verification

- `biome check src/wingtip-trails/ src/sky-flocks/ src/habitat-lights/`: 13 files checked, 0 issues.
- `pnpm --filter @arcward/render exec tsc --noEmit`: 0 errors.
- `vitest run --project node src/wingtip-trails/ src/sky-flocks/ src/habitat-lights/`: 3/3 files, 15/15 tests PASS (`[sky-flocks] CPU pack normalised=0.0592 ms`, `[habitat-lights] CPU pack normalised=0.1333 ms`).
- `CI=1 vitest run --project chromium-isolated --no-file-parallelism src/wingtip-trails/pass.browser.test.ts src/sky-flocks/pass.browser.test.ts src/habitat-lights/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: 4/4 files, 9/9 tests PASS on Apple Metal 3 (`f16=true, sw=false`, 1.87s):
  - `habitat-lights`: `1080p high p50=0.0851 ms` (`drawn=209, calls=1`)
  - `sky-flocks`: `1080p high p50=0.0974 ms` (`drawn=57, calls=1`)
  - `wingtip-trails`: `1080p high p50=0.0872 ms` (`trails=24, calls=1`)
  - `wgsl-compile`: PASS
- `node tools/check/src/cli.ts`: 16/16 repo checks passed.
- `pnpm --filter @arcward/web run build`: built cleanly (1,829 modules).
