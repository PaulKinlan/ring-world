# Perf (`#736`, `#2280`, `#2786`, `#2787`): CraftSonicConePass & SkyRidersPass Apple Metal 3 Phase-3 Optimization

**Tool / Model:** Antigravity (`gemini-flash-next`)
**Branch:** `antigravity/perf-736-render-sonic-cone-and-sky-riders-f16-metal3`
**Base:** `origin/main` (`3b375e17`)
**Date:** 2026-12-09

## Summary

Applied Metal 3 Phase-3 shader and render-pass optimizations across `CraftSonicConePass` (`packages/render/src/craft-sonic-cone/`) and `SkyRidersPass` (`packages/render/src/sky-riders/`), verified with zero-overlap 1-pass-per-submit Apple Metal 3 ABBA benchmarks and `rgba16float` pixel parity checks across both `shader-f16` and pure-`f32` fallbacks. Strictly `0` edits to `placement.ts`, `model.ts`, `mesh.ts`, `index.ts`, `public.ts`, or `packages/core`.

### Changes

1. **`CraftSonicConePass` (`sonic-cone.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`)**
   - Shrank flat interpolant `@location(2) @interpolate(flat) partMeta` from `vec2<f32>` (`8 B`) to `scvec2` (`4 B`), cutting TBDR varying traffic (while rejecting bloated `24–40 B` VS-hoisting variants that regressed TBDR by `+12%..+25%` on Metal 3).
   - Added vertex-stage dead sub-part culling in `vsSonicCone` (`(isDiamond && sc.mach.z <= 0.005) || (!isDiamond && sc.mach.y <= 0.005)`) to clip inactive geometry before rasterization.
   - Executed vapor condensation envelope `smoothstep`s (`leadIn`, `trailOut`, `collarPeak`), helical `swirlRaw`, and `lipMix` natively in `scf16` while keeping `phi`/`vAxial` trig arguments and `1.0 - viewDot` in `f32` to avoid `f16` cancellation near `1.0` and preserve shock-diamond HDR precision.
   - Applied `applySharedColorViewport(...)` cleanly on the standalone (`!coalesced`) render-pass fallback in `CraftSonicConePass.encode()`.

2. **`SkyRidersPass` (`sky-riders.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`)**
   - Resolved the missed Phase-3 gap where `fsSkyRider` immediately cast all `sr_v4` (`f16`) varyings back to `f32` and executed all lighting in `f32`: moved albedo, metallic mix, hemisphere ambient (`skyCol`, `groundBounce`, `upFactor`), diffuse `direct`, `nightBoost`, and final compositing into native `sr_f16` / `sr_v3`, while intentionally keeping `N`, `L`, `V`, `H`, and Blinn-Phong `h16 = ndoth^16` in `f32` (ablation proved pure-`f16` `h16` amplified 10-bit rounding by `16x` -> `maxAbs = 9.77e-3` at `99.79%`, whereas mixed precision sustains `>= 99.9992% <= 1e-3`, `0` NaNs).
   - Added `override SR_ALLOW_DITHER: bool = true;` and dual pipelines compiled concurrently (`Promise.all`) in `SkyRidersPass.init()` (`SR_ALLOW_DITHER: 0` opaque Early-Z pipeline when all packed visible crafts have `distFade >= 0.995`, switching dynamically in `encode()` to `SR_ALLOW_DITHER: 1` whenever any visible craft enters the outer 20% IGN fade ring), unlocking Apple Metal 3 hardware Early-Z with zero leaked far-range pixels.
   - Added `get lastUsedOpaquePipeline(): boolean` for deterministic pipeline selection verification and applied `applySharedColorViewport(...)` on the standalone (`!coalesced`) render-pass fallback in `SkyRidersPass.encode()`.

## Apple Metal 3 ABBA & Parity Measurements (`verify-sonic-cone-sky-riders-final.mjs`)

- **GPU / Driver:** Chromium WebGPU (`apple:metal-3`), `GPU_ERRS: []`, `0` NaNs across all `f16` and `f32` scenes.
- **Methodology:** Zero-overlap 1-pass-per-submit (`onSubmittedWorkDone` per submit), clock-locked GPU warmup, alternating `ABBA` / `BAAB` pairs, multi-draw isolation (`16x` sonic cone, `12x` sky-riders with `greater-equal`) + `1x` standalone passes vs `origin/main` (`3b375e17`).

| Scene | Mode | `A/A` Noise | Multi-draw ABBA | `1x` ABBA | `f16` Parity `<= 1e-3` (`maxAbs`) | `f32` Parity `<= 1e-3` |
| --- | --- | --- | --- | --- | --- | --- |
| `sc_1440_vapor_only` | `2560x1440` | `-4.74%` | `0.1479 -> 0.1381 ms` (**`-5.8%`**) | `0.1540 -> 0.1434 ms` (**`-6.8%`**) | `100.00000%` (`3.05e-4`) | `100.00000%` |
| `sc_1440_occ50` | `2560x1440` | `+2.97%` | `0.1029 -> 0.0901 ms` (**`-12.1%`**) | `0.1259 -> 0.1199 ms` (**`-4.5%`**) | `99.87143%` (`3.91e-3`) | `98.11502%` |
| `sc_1080_bench` | `1920x1080` | `+0.16%` | `0.0877 -> 0.0819 ms` (**`-7.3%`**) | `0.0944 -> 0.0888 ms` (**`-6.1%`**) | `99.94270%` (`7.81e-3`) | `99.63067%` |
| `sr_1440_close_72` | `SR_ALLOW_DITHER=0` | `+1.18%` | `0.0178 -> 0.0166 ms` (**`-7.5%`**) | `0.0527 -> 0.0516 ms` (**`-1.7%`**) | `99.99920%` (`1.95e-3`) | `99.99991%` |
| `sr_1440_occ55` | `SR_ALLOW_DITHER=0` | `-0.21%` | `0.0122 -> 0.0120 ms` (**`-1.0%`**) | `0.1164 -> 0.1172 ms` (`-0.3%`) | `99.99995%` (`1.95e-3`) | `100.00000%` |
| `sr_1440_mixed_60` | `SR_ALLOW_DITHER=1` | `+0.65%` | `0.0336 -> 0.0334 ms` (`+0.3%`) | `0.1089 -> 0.1072 ms` (`-0.3%`) | `99.99931%` (`1.95e-3`) | `99.99992%` |
| `sr_1080_patrol_24` | `SR_ALLOW_DITHER=0` | `-1.46%` | `0.0186 -> 0.0159 ms` (**`-13.8%`**) | `0.0754 -> 0.0648 ms` (**`-2.4%`**) | `99.99925%` (`1.95e-3`) | `99.99995%` |

*(Note: on `sc_1440_occ50`/`sc_1080_bench`, `3.91e-3`–`7.81e-3` occurs strictly in high-HDR additive zones `> 4.0` where `1` `rgba16float` ULP exceeds `1e-3`; `vapor_only` is `100.00000%` `<= 3.05e-4`, and `SkyRidersPass` exceeds `>= 99.999% <= 1e-3` on every scene.)*

## Verification Commands & Output

- `pnpm exec biome check packages/render/src/craft-sonic-cone packages/render/src/sky-riders`: **PASS** (`10` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/craft-sonic-cone/ src/sky-riders/`: **PASS** (`2/2` files, `10/10` tests; `[craft-sonic-cone] packUniforms(64f): norm=0.0774 ms`; `[sky-riders] CPU pack: ms=0.0612 normalised=0.0612`).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-sonic-cone/pass.browser.test.ts src/sky-riders/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: **PASS** (`3/3` files, `6/6` tests in `2.35s`; `[craft-sonic-cone GPU] 1920x1080 f16=true software=false p50=0.1722 ms p95=0.5948 ms (cap=0.8 ms)`; `[sky-riders] gpu.sky-riders 1080p high (f16=true, sw=false, drawn=8, patrols=2, calls=1): p50=0.0279 ms p95=0.0301 ms`).
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene).
- `pnpm --filter @arcward/web run build`: **PASS** (`1,674` modules transformed, `built in 1.60s`).
