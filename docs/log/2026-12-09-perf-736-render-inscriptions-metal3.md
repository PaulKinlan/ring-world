# 2026-12-09 — Metal 3 Hardware GPU Profiling: InscriptionsPass (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`gemini`)
- **Branch:** `antigravity/perf-736-render-inscriptions-metal3`
- **Scope:** Real Apple Metal 3 hardware X-ray profiling and verified `>= 5%` optimization across:
  - Kept & optimized: `packages/render/src/inscriptions/` (`InscriptionsPass`)
  - Profiled & left untouched (Pareto-optimal `< 5%` headroom, `0` churn): `packages/render/src/micro-life/` (`MicroLifePass`), `packages/render/src/signal-cairns/` (`SignalCairnsPass`)

## Baseline X-Ray & Sub-Stage Breakdown (Apple Metal 3, `hasF16: true`, `gpuErrors: []`)

Using zero-overlap isolated render-pass timestamp queries (`[A, B, B, A] x 6/8`, `loadOp: 'clear'`, `depthReadOnly: true`, empty clear+store floor subtraction) plus `rgba16float` sampled pixel parity checks (`gt1e3`, `maxAbs`, `nans`):

1. **`MicroLifePass` (`384` high-density instances, `2560x1440`):**
   - Total net draw cost: `0.0067 ms` (`K=64`, empty clear floor `0.0315 ms`).
   - Full-FS noop (`ML_1_X_fsnoop`) only changed total draw time by `-8.05%` (`0.0067 -> 0.0061 ms`, `< 1 us` fragment headroom; VS+draw setup `0.0048 ms`). Realizable optimization `< 5%` -> left untouched (`0` churn).
2. **`SignalCairnsPass` (`64` mixed cairns & beacons, `2560x1440` & `1920x1080`):**
   - Total net draw cost (`K=24`): `0.057 ms` (`1440p`), `0.037 ms` (`1080p`).
   - Removing `discard;` (`SC_2_nodisc`) regressed **`+15.87%`** (`1440p`: `0.0642 -> 0.0766 ms`) because depthless billboard blending relies on `discard;` to avoid `RGBA16F` blender read-modify-write across transparent margins.
   - Pre-depth analytic box/glow rejection (`SC_1_predepth`) regressed `+2.58%` (`1440p`) / `+13.80%` (`1080p`); combining pre-depth rejection with `f16` fragment math (`SC_2_pre_f16`) measured only `-1.19%` (`1440p`) / `-4.14%` (`1080p`) while failing parity (`99.68% <= 1e-3`, `gt1e3 = 4,859–8,723`). Left untouched (`0` churn).
3. **`InscriptionsPass` (`64` visible OBB monolith/floor decals, `2560x1440` & `1920x1080`):**
   - Baseline net draw cost (`K=4`): **`0.436 ms`** (`1440p`), **`0.253 ms`** (`1080p`).
   - Full-FS noop (`IN_1_X_fsnoop`) dropped net time by `-91.35%` (`0.4329 -> 0.0374 ms` `1440p`) / `-90.43%` (`1080p`).
   - Dynamic non-DCE sub-stage probes (`passParams.info.w < -1.0`):
     - Depth load alone (`IN_X_just_depth`): `0.0944 ms` (`1440p`), `0.0541 ms` (`1080p`)
     - Depth + `unprojectReversedZ` + OBB bounds (`IN_X_1_obb`): `0.1984 ms` (`1440p`), `0.1142 ms` (`1080p`)
     - `+ distFade` + 1st `glyphAtlas` SDF (`IN_X_2_sdf1`): `0.2481 ms` (`1440p`), `0.1435 ms` (`1080p`)
     - `+ sdfR/sdfB` + `normalRoughTex` (`IN_X_3_nr`): `0.2668 ms` (`1440p`), `0.1566 ms` (`1080p`)
   - Replacing `discard;` in `fs` with `return vec4<f32>(0.0);` (restoring Metal 3 hardware Early-Z / Forward Pixel Kill on `depthCompare: 'less-equal'` while keeping `src-alpha / one-minus-src-alpha` color and `one / one-minus-src-alpha` alpha output bit-exact) cut `1440p` by **`-33.85%`** and `1080p` by **`-32.74%`** at `maxAbs = 0.00000`.
   - Switching lighting/inlay math to native `f16` (`enable f16; alias insf16 = f16; alias insvec3 = vec3<f16>;`, gated on `device.features?.has?.('shader-f16') === true` and `1e-4` `inverseSqrt` clamp) pushed total speedup to **`-35.41%` (`1440p`) / `-34.54%` (`1080p`)** while keeping OBB unproject, SDF texture sampling, edge bevel differences (`gradT`/`gradB`), and coverage `alpha` in `f32` (`100.0000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 0.00098`).
   - Also tested and rejected (kept `0` churn):
     - Full `f16` SDF/gradient math (`IN_3_nodisc_f16`): `99.28%` parity (`gt1e3 = 19,870`, `maxAbs = 0.00391`).
     - `<uniform>` decal array (`IN_5_hyb_unif`): slightly slower than `<storage, read>` (`0.2839 vs 0.2812 ms`).
     - Split-branch OBB reject + reciprocal `clip.w` (`IN_4_f16_fastobb` / `IN_4_hyb_invW`): regressed via SIMD branch divergence (`0.2914 ms`).

## Changes Made

1. **`packages/render/src/inscriptions/inscriptions.wgsl`:**
   - Added pure-`f32` default type aliases (`alias insf16 = f32; alias insvec3 = vec3<f32>;`) overridable to native `f16` via `buildInscriptionsShaderWgsl(true)`.
   - Replaced all `8` fragment `discard;` sites with `return vec4<f32>(0.0);` (bit-exact blend no-op restoring Metal 3 Early-Z / Forward Pixel Kill on `depthCompare: 'less-equal'`).
   - Moved post-bevel-gradient normal perturbation, sun/ring irradiance, stone recess shading, and decoded alloy inlay math onto `insf16`/`insvec3` with `insf16(1e-4)` `inverseSqrt` clamps.
2. **`packages/render/src/inscriptions/pass.ts`:**
   - Exported `buildInscriptionsShaderWgsl(useShaderF16 = false)` and kept `INSCRIPTIONS_SHADER_WGSL = buildInscriptionsShaderWgsl(false)` pure `f32`.
   - Gated `device.features?.has?.('shader-f16') === true` in `init()`.
   - Added `!ctx?.view || !ctx.colorView || !ctx.depthView || !ctx.frameUniforms || !ctx.encoder` guard and optional `targets?.views?.normalRoughness` chaining in `encode()`.
   - Added 5-arg `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` inside standalone `beginRenderPass` nested `try/finally`.
3. **`packages/render/src/inscriptions/inscriptions.test.ts`:**
   - Updated WGSL normalize guard assertion to `insf16(1e-4)`.
   - Added unit coverage for `buildInscriptionsShaderWgsl(false|true)`, `device.features.has('shader-f16')` runtime gating, zero `discard;`s, missing `frameUniforms` early return, 5-arg dynamic-resolution viewport/scissor (`960x540` vs `1280x720`), and both `colorAttachment.view`/`depthStencilAttachment.view` reset on throwing `end()`.

## Final Apple Metal 3 Results (`HEAD` vs `origin/main` `77300353`, `rgba16float`)

| Scenario (`K=4`) | Variant | `origin/main` -> `HEAD` (net/draw) | Net Delta | `p10` Delta | Parity (`<= 1e-3`) | `gt1e3` / `maxAbs` / `nans` |
| --- | --- | --- | --- | --- | --- | --- |
| `IN_1440_wall` (`clear=0.0077 ms`) | `IN_live_f16` | `0.4363 -> 0.2816 ms` | **`-35.41%`** | **`-35.54%`** | `100.0000%` | `0` / `0.00098` / `0` |
| `IN_1440_wall` | `IN_fallback_f32` | `0.4345 -> 0.2875 ms` | **`-33.85%`** | **`-33.96%`** | `100.0000%` | `0` / `0.00000` / `0` |
| `IN_1440_angle` (`clear=0.0087 ms`) | `IN_live_f16` | `0.4029 -> 0.2662 ms` | **`-33.94%`** | **`-34.15%`** | `100.0000%` | `0` / `0.00098` / `0` |
| `IN_1440_angle` | `IN_fallback_f32` | `0.4023 -> 0.2714 ms` | **`-32.64%`** | **`-32.71%`** | `100.0000%` | `0` / `0.00000` / `0` |
| `IN_1080_wall` (`clear=0.0060 ms`) | `IN_live_f16` | `0.2531 -> 0.1654 ms` | **`-34.54%`** | **`-34.73%`** | `100.0000%` | `0` / `0.00098` / `0` |
| `IN_1080_wall` | `IN_fallback_f32` | `0.2521 -> 0.1704 ms` | **`-32.74%`** | **`-32.68%`** | `100.0000%` | `0` / `0.00000` / `0` |

## Verification

- `node .../verify-inscriptions-final.mjs`: Metal 3 (`hasF16: true`, `gpuErrors: []`), `100.0000% <= 1e-3`, `0` NaNs across `1440p` & `1080p`.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/inscriptions/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `2/2` files, `3/3` tests PASS (`laptop 1920x1080 p50=0.1248 ms p95=0.1278 ms`, `hero 2560x1440 p50=0.1903 ms p95=0.1947 ms`).
- Off-GPU checks on final commit (`biome check`, `@arcward/render tsc --noEmit`, `vitest --project node src/inscriptions/`, `node tools/check/src/cli.ts`, `@arcward/web run build`): PASS.
