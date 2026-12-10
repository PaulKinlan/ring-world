# 2026-12-09 — Phase-4 Metal 3 X-Ray & Early-Z Optimization: ZodiacalBand, TwilightArch, CircumzenithalArc, GreenFlash

**Session / Tool:** `render-terrain` (`[antigravity gemini-flash-next]`)
**Refs:** `#736`, `#2280`, `#9208`, `#9404`
**Branch:** `antigravity/perf-736-render-zodiacal-twilight-cza-greenflash-metal3`

## Summary

Profiled `ZodiacalBandPass`, `TwilightArchPass`, `CircumzenithalArcPass`, and `GreenFlashPass` on Apple Metal 3 WebGPU (`hasF16: true`, `hasTimestamp: true`, Chromium WebGPU with `--enable-dawn-features=disable_timestamp_query_quantization`, `30` frames -> `n = 48` paired `ABBA` samples per resolution at `2560x1440` and `1920x1080`, `batch = 32` draws/pass over `65%` open sky `depth = 0.0` + `35%` opaque foreground terrain `depth = 0.25`). All 4 passes delivered verified `-58%` to `-84%` `iqm` wins on `readOnlyDepth` (`>= -75%` in pure-`f32` fallback where noted and `-8%` to `-69%` `p10` on `depthless`) at exact **`100.000000% <= 1e-3`** `rgba16float` parity (`gt1e3 = 0`, `occBleeds = 0`, `0` NaNs, `errors: []`).

## Apple Metal 3 VS `depthTex` Scheduling Discovery

A/B ablation (`*_hw` vs `*_hw_novs`) established that stripping `textureDimensions(depthTex, 0)` from the vertex shader on coalesced `readOnlyDepth` draws causes a ~2.8x–3.0x Metal 3 stall (`-54%..-56% iqm` with VS `textureDimensions(depthTex, 0)` vs `-4%..-6% iqm` without it). All 4 shaders retain a non-DCE `textureDimensions(depthTex, 0)` clip guard in `vs` (`z = 2.0` on missing `depthTex`, `VERTEX | FRAGMENT` visibility on bindings `0`, `1`, `2`) alongside pipeline-specialized `*_HW_DEPTH` (`0` = `depthless` `textureLoad(depthTex)` fallback, `1` = `readOnlyDepth` & standalone hardware `depthCompare: 'greater-equal'` Early-Z at `z = 1e-6`).

## Pass Changes & Verified Metal 3 Measurements (`hasF16: true`, `errors: []`)

1. **`ZodiacalBandPass` (`packages/render/src/zodiacal-band/{zodiacal-band.wgsl,pass.ts,pass.test.ts}`)**
   - **Shader:** Added `override ZB_HW_DEPTH: bool = false`, VS non-DCE `textureDimensions(depthTex, 0)` clip guard, VS `rawDir` + flat `ripSC` ripple phases, quadruple-angle Chebyshev `c4/s4` identity eliminating `atan2`/`sin`, merged `exp2` exponents, and `zb_f`/`zb_vec3` (`f16`) narrowing with pure-`f32` `ZODIACAL_BAND_SHADER_WGSL` preserved.
   - **2560x1440 `ro_f16`:** `p10` `0.1483 -> 0.0816 ms` (`-44.98%`), `p50` `0.2119 -> 0.0817 ms` (`-61.44%`), `iqm` `0.2142 -> 0.0817 ms` (`-61.86%`), `pairedMed -54.71%`; `vsLive = 100.000000%`, `vsF32 = 100.000000%` (`gt1e3 = 0`, `occBleeds = 0`, `maxAbs = 0.000244`, `0` NaNs).
   - **1920x1080 `ro_f16`:** `p10` `0.0839 -> 0.0464 ms` (`-44.70%`), `p50` `0.1199 -> 0.0465 ms` (`-61.22%`), `iqm` `0.1201 -> 0.0465 ms` (`-61.28%`), `pairedMed -54.48%`; `100.000000%` (`gt1e3 = 0`, `maxAbs = 0.000244`).
   - **Fallback / Depthless:** `ro_f32` `-57.23% iqm` (`1440p`) / `-57.10% iqm` (`1080p`) @ `100.000000%` (`maxAbs = 0.000122`); `dl_f16` `-16.78% p10` (`1440p`) / `-16.69% p10` (`1080p`).

2. **`TwilightArchPass` (`packages/render/src/twilight-arch/{twilight-arch.wgsl,pass.ts,pass.test.ts}`)**
   - **Shader (`sunElevRad = -0.11` blended twilight + zodiacal):** Added `override TA_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` clip guard, VS `rawDir` + flat `venusCol`/`shadowCol` tint hoist, below-horizon check before `textureLoad(depthTex)` on `depthless`, `exp2` replacement, and `ta_f`/`ta_vec3` (`f16`) narrowing with pure-`f32` `TWILIGHT_ARCH_SHADER_WGSL` preserved.
   - **2560x1440 `ro_f16`:** `p10` `0.1156 -> 0.0719 ms` (`-37.80%`), `p50` `0.1731 -> 0.0723 ms` (`-58.23%`), `iqm` `0.1741 -> 0.0723 ms` (`-58.47%`), `pairedMed -50.17%`; `100.000000%` (`gt1e3 = 0`, `occBleeds = 0`, `maxAbs = 0.000122`, `0` NaNs).
   - **1920x1080 `ro_f16`:** `p10` `0.0653 -> 0.0407 ms` (`-37.67%`), `p50` `0.0977 -> 0.0409 ms` (`-58.14%`), `iqm` `0.0977 -> 0.0408 ms` (`-58.24%`), `pairedMed -50.03%`; `100.000000%` (`gt1e3 = 0`, `maxAbs = 0.000122`).
   - **Fallback / Depthless:** `ro_f32` `-54.92% iqm` (`1440p`) / `-54.86% iqm` (`1080p`) @ `100.000000%` (`maxAbs = 0.000061`); `dl_f16` `-8.13% p10` (`1440p`) / `-8.12% p10` (`1080p`).

3. **`CircumzenithalArcPass` (`packages/render/src/circumzenithal-arc/{circumzenithal-arc.wgsl,pass.ts,pass.test.ts}`)**
   - **Shader:** Added `override CZA_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` clip guard + `invDims`, tight `16x1` curved sky-ribbon mesh (`CIRCUMZENITHAL_ARC_VERTEX_COUNT = 96`, seamless fullscreen quad fallback when `minFwd <= 0.14`), flat `sinMin`/`sinMax`/`cosAzMin`/`timeOff` trig bounds rejecting non-band fragments before `atan2`/`asin`, `4x exp2`, and `cza_f`/`cza_vec3` (`f16`) narrowing with pure-`f32` `CIRCUMZENITHAL_ARC_SHADER_WGSL` preserved.
   - **2560x1440 `ro_f16`:** `p10` `0.0632 -> 0.0104 ms` (`-83.54%`), `p50` `0.0666 -> 0.0110 ms` (`-83.48%`), `iqm` `0.0666 -> 0.0110 ms` (`-83.48%`), `pairedMed -83.98%`; `100.000000%` (`gt1e3 = 0`, `occBleeds = 0`, `maxAbs = 0.000732`, `0` NaNs).
   - **1920x1080 `ro_f16`:** `p10` `0.0385 -> 0.0073 ms` (`-81.04%`), `p50` `0.0462 -> 0.0084 ms` (`-81.82%`), `iqm` `0.0454 -> 0.0084 ms` (`-81.50%`), `pairedMed -80.55%`; `100.000000%` (`gt1e3 = 0`, `maxAbs = 0.000732`).
   - **Zoom / Fallback / Depthless:** `fovRad = 0.24` (`320x180`) `-42.42% iqm` @ `100.000000%` (`maxAbs = 0.000977`); `ro_f32` `-81.90% iqm` (`1440p`) / `-79.91% iqm` (`1080p`) @ `100.000000%` (`maxAbs = 0.000244`); `dl_f16` `-69.35% p10 / -21.79% iqm` (`1440p`) / `-66.02% p10 / -20.88% iqm` (`1080p`).

4. **`GreenFlashPass` (`packages/render/src/green-flash/{green-flash.wgsl,pass.ts,pass.test.ts}`)**
   - **Shader:** Added `override GF_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` clip guard + integer-pixel-snapped spherical-cap bounding triangle (`draw(3, 1)`, fullscreen fallback when `minFwd <= 0.14`), single-`inverseSqrt` horizontal direction, and subnormal-free sqrt-scaled `gf_f` (`f16`) `exp2` evaluation (fixing an initial `99.968%` `f16` subnormal rounding drift to exact `100.000000%`), preserving pure-`f32` `GREEN_FLASH_SHADER_WGSL`.
   - **2560x1440 `ro_scaled_f16`:** `p10` `0.0408 -> 0.0091 ms` (`-77.70%`), `p50` `0.0484 -> 0.0098 ms` (`-79.75%`), `iqm` `0.0484 -> 0.0099 ms` (`-79.55%`), `pairedMed -78.23%`; `100.000000%` (`gt1e3 = 0`, `occBleeds = 0`, `maxAbs = 0.000977`, `0` NaNs).
   - **1920x1080 `ro_scaled_f16`:** `p10` `0.0215 -> 0.0051 ms` (`-76.28%`), `p50` `0.0243 -> 0.0055 ms` (`-77.37%`), `iqm` `0.0243 -> 0.0055 ms` (`-77.37%`), `pairedMed -77.21%`; `100.000000%` (`gt1e3 = 0`, `maxAbs = 0.000977`).
   - **Zoom / Fallback / Depthless:** `fovRad = 0.35` (`320x180`) `-48.65% iqm` @ `100.000000%` (`maxAbs = 0.000732`); `ro_f32` `-78.94% iqm` (`1440p`) / `-75.59% iqm` (`1080p`) @ `100.000000%` (`maxAbs = 0.000244`); `dl_mix_f16` `-65.79% p10 / -21.12% iqm` (`1440p`) / `-63.71% p10 / -17.58% iqm` (`1080p`).

## Pass Hygiene & Unit Tests (`pass.ts`, `pass.test.ts`)

- Switched coalesced and standalone passes to explicit `*_HW_DEPTH` `depthless`/`readOnlyDepth` (`greater-equal`) pipelines (`#initToken` / `#destroyed` cancellation preserved), upgraded BGL visibilities to `SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT`, applied 5-arg `applySharedColorViewport(..., targetW, targetH, ctx.width, ctx.height)` on coalesced and standalone draws inside nested `try/finally` with `depthReadOnly: true`, guarded `!ctx?.view || !ctx.frameUniforms || !ctx.depthView` and standalone `!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'`, and cleared `#depthAttachment.view` in both `finally` and `destroy()`.
- Added standalone `640x360` dynres, invalid-dimension fallback, missing-input/invalid-encoder guards, attachment cleanup on throw, and `*_HW_DEPTH` WGSL assertions across all 4 `pass.test.ts` suites.

## Final Verification Results

- **Metal 3 Chromium (`vitest run --root packages/render --project chromium-isolated --no-file-parallelism`):** `5/5` files (`9/9` tests) PASS in `2.86s` (`circumzenithal-arc p50=0.0100 ms p95=0.0150 ms`, `zodiacal-band p50=0.0050 ms p95=0.0100 ms`, `green-flash CPU=0.0350 ms`, `twilight-arch CPU=0.0300 ms`, `wgsl-compile` PASS; all `f16=true, software=false`).
- **Node Unit Tests (`vitest run --root packages/render --project node src/zodiacal-band src/twilight-arch src/circumzenithal-arc src/green-flash`):** `4/4` files (`27/27` tests) PASS in `1.36s`.
- **Biome & TypeScript:** `biome check --vcs-enabled=false` (`20` files, `0` fixes needed) & `tsc -p packages/render/tsconfig.json --noEmit` (`0` errors) PASS.
- **Repo Checks & Web Build:** `node tools/check/src/cli.ts` (`17/17` PASS), `(cd apps/web && ../../node_modules/.bin/vite build)` (`1,871` modules transformed, `built in 1.11s`) PASS.
