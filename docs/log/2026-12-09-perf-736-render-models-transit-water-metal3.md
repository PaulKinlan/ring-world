# 2026-12-09 — Phase-4 Real Apple Metal 3 Optimization: ModelPass, TransitRidePass & WaterPass (Refs #736, #2280)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`, swarm worker `render-post`)
- **Branch:** `antigravity/perf-736-render-models-transit-water-metal3`
- **Scope:** Strictly `packages/render/src/{models,transit-ride,water}/*` + this log (`0` edits to `prepass/`, `packages/core`, `index.ts`, `public.ts`, or lockfiles).

## Summary of Changes

1. **`ModelPass` (`packages/render/src/models/{material/material.wgsl.ts, model.wgsl.ts, pass.ts, model.wgsl.test.ts, pass.test.ts}`):**
   - Dropped dead round-2 `v.y`/`v.z` updates in `mmPcg3` (`mmHash3` reads `.x` only).
   - Added single-pass in-place `modelSurfaceCore(i, jitMul)` eliminating the 11-float `ModelWearState` live-register struct and duplicate stage branches on the lit fragment path while keeping `modelSurface(i)` / `modelRoughness(i)` backwards-compatible.
   - Hoisted per-instance tint multiplier `jitMul` (3 `mmHash3` calls) to `@vertex` `@location(8) @interpolate(flat) jitMul: vec3<f32>` for both `modelSurfaceCore` and `modelSurfaceMacro`.
   - Added `override MODEL_MACRO_ONLY: bool = false` and zero-alloc `#bucketMacroOnly` tracking (`dist >= 100.5 + scaledRadius`) in `ModelPass` to route all-distant `(model, lod)` buckets through dedicated macro-only lit pipelines (`pLitMacro`, `pLitMacroFade`, `pLitMacroEqual`) that avoid compiling 3D noise live registers.
   - Added opt-in `useF16` support to `buildModelShaderWgsl(surface, useF16 = false)` (pure-`f32` `MODEL_SHADER_WGSL` export preserved; `device.features?.has('shader-f16')` runtime guard in `ModelPass.init()`), using `f16` for hemi/IBL helpers while keeping `horizonGlow`, `isGlass`, and HDR `direct + color` accumulation in `f32` (`exp2(log2(ndoth) * ...)` for dual-lobe specular).
   - Pass hygiene: `!ctx.frameUniforms` guard in `#prepare()`/`encode()`, 5-arg `applySharedColorViewport` on both coalesced and standalone passes, and nested `try { pass?.end(); } finally { ... }` clearing attachment views even if `end()` throws.

2. **`TransitRidePass` (`packages/render/src/transit-ride/{transit-ride.wgsl, pass.ts, transit-ride.test.ts}`):**
   - Hoisted screen-space aspect-corrected `p` to `@vertex` (`binding 1` visibility `VERTEX | FRAGMENT`).
   - Added early center exit `r2 <= 0.1260` (exact `periphMask <= 0.002` threshold) when `!TR_HAS_FLICKER`, folded `1 / (2 * pi)` + `0.5` directly into `trFastAtan2Turns`, gated `streamPos > 0.35`, used `r2 > 0.3025` for rim edge, removed redundant `dot(totalRgb, totalRgb) <= 1e-8` branch under additive blending, and exported `buildTransitRideShaderWgsl(useF16 = false)` (pure-`f32` `TRANSIT_RIDE_SHADER_WGSL` preserved; `shader-f16` runtime guard for `rimEdge`/`bandArc`/`farMask`/`periphH` with `f32` `sectorLocal`/`streamPos`/`totalRgb` sum).
   - Pass hygiene: `!ctx.frameUniforms || !ctx.depthView` guard + standalone `!ctx.colorView || !ctx.encoder` guard + 5-arg `applySharedColorViewport` on standalone `beginRenderPass`.

3. **`WaterPass` (`packages/render/src/water/{water.wgsl, pass.ts, pass.test.ts}`):**
   - Added `override W_HW_DEPTH: bool = false`, `override W_HAS_ONEILL_LIT: bool = true`, and `override W_HAS_FAR_LIT: bool = true` in `water.wgsl`.
   - Removed all `discard;` statements from `fs` (returning `vec4<f32>(0.0)` is a bit-exact no-op under `src-alpha/one-minus-src-alpha` color + `one/one-minus-src-alpha` alpha blending with `depthWriteEnabled: false`), unlocking hardware TBDR Early-Z (`depthReadOnly: true`, `depthCompare: 'greater'`) and skipping per-pixel `textureDimensions`/`textureLoad(sceneDepthTex)` when `W_HW_DEPTH == true` while preserving `W_HW_DEPTH == false` for depthless `sharedColorPass` callers.
   - Added `readOnlyDepth` lit pipeline cache (`W_HW_DEPTH: 1`) alongside depthless (`W_HW_DEPTH: 0`), `createSharedColorPipelines` for `water.underwater`, `resolveSharedColorPipeline` coalescing on both `hasReadOnlyDepth` and depthless hosts, standalone `depthReadOnly: true` attachment when `ctx.depthView` is present, `!ctx.frameUniforms` guard, optional chaining on `ctx.targets?.views?.sceneCopy`/`reflection`, and 5-arg `applySharedColorViewport` on both coalesced and standalone `water.lit` and `water.underwater` passes inside nested `try/finally`.

## Real Apple Metal 3 Measurements (Live HEAD vs `origin/main`, clock-locked ABBA `SWEEPS=9, K=3`, `f16=true, sw=false, valErr=null`)

| Pass / Case | `live_f16` (A -> B, Delta) | `live_f16` Parity (`<= 1e-3`, `maxAbs`, NaNs) | `fallback_f32` (A -> B, Delta) | `fallback_f32` Parity |
| --- | --- | --- | --- | --- |
| `ModelPass` `1440p` close (`modelSurfaceCore`) | `0.3054 -> 0.2764 ms` (**`-9.50%`**) | `99.9994%` (`gt1e3=21`, `0.001465`, `0`) | `0.3544 -> 0.3256 ms` (**`-8.13%`**) | `100.0000%` (`gt1e3=0`, `0.000488`, `0`) |
| `ModelPass` `1440p` far (`MODEL_MACRO_ONLY`) | `0.3720 -> 0.3291 ms` (**`-11.53%`**) | `99.9990%` (`gt1e3=38`, `0.001465`, `0`) | `0.3721 -> 0.3380 ms` (**`-9.16%`**) | `100.0000%` (`gt1e3=0`, `0.000488`, `0`) |
| `ModelPass` `1080p` close (`modelSurfaceCore`) | `0.5274 -> 0.4845 ms` (**`-8.13%`**) | `99.9995%` (`gt1e3=11`, `0.001465`, `0`) | `0.5256 -> 0.4901 ms` (**`-6.75%`**) | `100.0000%` (`gt1e3=0`, `0.000244`, `0`) |
| `ModelPass` `1080p` far (`MODEL_MACRO_ONLY`) | `0.2461 -> 0.2216 ms` (**`-9.97%`**) | `99.9993%` (`gt1e3=15`, `0.001465`, `0`) | `0.2456 -> 0.2258 ms` (**`-8.10%`**) | `100.0000%` (`gt1e3=0`, `0.000244`, `0`) |
| `TransitRidePass` `1440p` `tubeNoFlk` | `0.4175 -> 0.3756 ms` (**`-10.03%`**) | `100.0000%` (`gt1e3=0`, `0.000916`, `0`) | `0.4176 -> 0.3822 ms` (**`-8.48%`**) | `100.0000%` (`gt1e3=0`, `0.000916`, `0`) |
| `TransitRidePass` `1080p` `tubeNoFlk` | `0.2431 -> 0.2197 ms` (**`-9.64%`**) | `100.0000%` (`gt1e3=0`, `0.000488`, `0`) | `0.2427 -> 0.2230 ms` (**`-8.14%`**) | `100.0000%` (`gt1e3=0`, `0.000488`, `0`) |
| `TransitRidePass` `1440p` `rimFull` | `0.5929 -> 0.5657 ms` (**`-4.58%`**) | `99.9999%` (`gt1e3=5`, `0.001465`, `0`) | `0.5932 -> 0.5691 ms` (**`-4.06%`**) | `100.0000%` (`gt1e3=0`, `0.000977`, `0`) |
| `TransitRidePass` `1080p` `rimFull` | `0.3435 -> 0.3278 ms` (**`-4.56%`**) | `99.9998%` (`gt1e3=4`, `0.001465`, `0`) | `0.3434 -> 0.3310 ms` (**`-3.61%`**) | `100.0000%` (`gt1e3=1`, `0.001099`, `0`) |
| `WaterPass` `1440p` `coast_occ50` | `0.7398 -> 0.3739 ms` (**`-49.45%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) | `1.1542 -> 0.6744 ms` (**`-41.57%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) |
| `WaterPass` `1080p` `coast_occ50` | `0.3214 -> 0.1946 ms` (**`-39.45%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) | `0.3445 -> 0.2059 ms` (**`-40.23%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) |
| `WaterPass` `1440p` `coast_open` | `0.4472 -> 0.4288 ms` (**`-4.10%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) | `0.4864 -> 0.4667 ms` (**`-4.05%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) |
| `WaterPass` `1080p` `coast_open` | `0.3999 -> 0.4040 ms` (`+1.02%`; R2 `-8.24%`) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) | `0.3704 -> 0.3519 ms` (**`-4.99%`**) | `100.0000%` (`gt1e3=0`, `0.000000`, `0`) |

## Verification

- **Real Apple Metal 3 `chromium-isolated --no-file-parallelism`:**
  - Full 6-file sweep (`water/pass.browser.test.ts` `5/5`, `models/pass.browser.test.ts` `12/12` `laptop 1080p p50=0.7285 ms / hero 1440p p50=1.1472 ms / eqMaxDiff=0.00e+0`, `models/material/material.browser.test.ts` `3/3`, `transit-ride/pass.browser.test.ts` `2/2`, `frame/coalesce.browser.test.ts` `2/2`, `wgsl/wgsl-compile.browser.test.ts` `1/1`): **`6/6` files (`25/25` tests) PASS**, plus re-verified `transit-ride/pass.browser.test.ts` + `wgsl-compile.browser.test.ts` (`2/2` files, `3/3` tests PASS in `1.80s`) after the final 3-line `transit-ride.wgsl` cleanup.
- **Node tests, lint, typecheck, repo checks & web build (post-log, exact pushed commit):**
  - `biome check` on `packages/render/src/{models,transit-ride,water}/` (`0` issues)
  - `@arcward/render tsc --noEmit` (`0` errors)
  - `vitest run --project node src/models/ src/transit-ride/ src/water/` (`15/15` files, `115/115` tests PASS)
  - `node tools/check/src/cli.ts` (all checks PASS)
  - `pnpm --filter @arcward/web run build` (clean build)
  - `#8544` IP diff check (`0` hits)
