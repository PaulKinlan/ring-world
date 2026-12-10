# 2026-12-09 — Phase 3 Metal 3 GPU Optimization: `CloudGloryPass` (`?flags=cloud-glory`)

- **Tool / Model:** `[antigravity gemini-pro-next]` (`render-taa` swarm worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-cloud-glory-f16-phase3-metal3`

## Summary of Optimizations

1. **Exact 3D Tangent-Plane 12-gon Cone Geometry (`cloud-glory.wgsl`, `pass.ts`):**
   - Replaced the fullscreen 3-vertex triangle (which rasterized and depth-loaded 100% of screen pixels even though the 12.6° anti-solar glory covers <10% of the viewport) with a vertex-shader-generated 12-triangle (`CLOUD_GLORY_VERTEX_COUNT = 36`, zero vertex buffers) tangent-plane dodecagon circumscribed around the `cos = 0.9760` (`12.58°`, `+0.43°` margin beyond active `outerEnv > 0.002` at `12.15°`) anti-solar cone.
   - Every polygon vertex lies on the 3D tangent plane `dot(ray, antiSun) == 1.0` and projects in homogeneous clip space `pos = vec4(cx, cy, 1e-6 * cz, cz)`. Because perspective-correct interpolation preserves `dot(in.ray, antiSun) == 1.0`, the fragment shader recovers `cosAnti = inverseSqrt(dot(in.ray, in.ray))` directly (eliminating per-pixel ray reconstruction and `dot(rd, antiSun)`) and rejects outer corners early on `len2 > 1.0470` before `inverseSqrt`/`sqrt`.
   - Guaranteed `cz >= +0.0264 > 0` across all 12 vertices for every valid frame (`dotFwd > CLOUD_GLORY_MIN_DOT_FWD = 0.25`), with hardware homogeneous clipping at viewport edges.
2. **Hardware Early-Z Reversed-Z Sky Rejection on Coalesced `readOnlyDepth` (`cloud-glory.wgsl`, `pass.ts`):**
   - Compiled the coalesced `readOnlyDepth` pipeline with `override CG_EARLY_Z = 1` and `depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' }`, matching `pos.z / pos.w = 1e-6` (`1e-6 < sceneDepth` <=> `sceneDepth > 1e-6`).
   - Hardware Early-Z discards empty sky (`depth == 0.0`) before fragment invocation and eliminates per-pixel `textureDimensions(depthTex)` + `textureLoad(depthTex)` inside coalesced frames, while the depthless/standalone pipeline keeps `CG_EARLY_Z = false` with explicit `textureLoad(depthTex)` gating and `applySharedColorViewport`.
3. **Conditional `shader-f16` + Vectorized `exp2` Gaussians + Pre-Wrapped Shimmer (`cloud-glory.wgsl`, `pass.ts`):**
   - Added `buildCloudGloryShaderWgsl(useF16)` gated on `device.features?.has('shader-f16') === true` with automatic pure-`f32` fallback (`pass.usesF16`).
   - Kept ray length / `thetaDeg` in `f32` to avoid small-angle cancellation near `cosAnti ≈ 1`, then evaluated all 7 Mie diffraction Gaussians (aureole + 1st/2nd-order RGB rings), vertex-wrapped `drift` mist shimmer, and WCAG-calm HDR clamping in `cg_f`/`cg_v3` (`f16` on Metal 3, `f32` fallback) using pre-folded `exp2(-(d * d))` constants (`k = sqrt(0.5 * log2(e)) / sigma`), zero `pow()`, zero derivatives, and zero `discard`.

## Apple Metal 3 Clock-Locked ABBA Measurements (`ablate-cloud-glory-final.mjs`)

Measured on Apple Silicon Metal 3 Chromium (`--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`), 16 draws/pass minus empty-pass floor, 20 interleaved ABBA rounds (`n = 20`, `gpuErrors = []`, `selfCheck` A/A noise `0.00%..0.30%`):

| Scene | `ro_base` (ms) | `ro_opt_f16` (ms) | Delta (`ro_opt_f16`) | `ro_opt_f32` Delta | `dl_opt_f16` Delta | Parity (`<= 1e-3`, `gt1e3`, `maxAbs`, `nans`) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `1440_full_ground` (`2560x1440`, 60° FOV) | `0.0580` | **`0.0084`** | **`-85.69%`** (`6.9x`) | `-84.14%` | `-85.25%` | `100.00000%`, `gt1e3 = 0`, `maxAbs = 0.000732`, `0` NaNs |
| `1440_wide_glory` (`2560x1440`, 34° FOV) | `0.0678` | **`0.0208`** | **`-69.47%`** (`3.3x`) | `-64.90%` | `-64.13%` | `100.00000%`, `gt1e3 = 0`, `maxAbs = 0.000854`, `0` NaNs |
| `1440_half_sky` (`2560x1440`, half sky/ground) | `0.0452` | **`0.0060`** | **`-86.50%`** (`7.5x`) | `-85.62%` | `-85.84%` | `100.00000%`, `gt1e3 = 0`, `maxAbs = 0.000732`, `0` NaNs |
| `1440_extreme_edge` (`2560x1440`, `antiNdc=[1.43,-0.74]`) | `0.0556` | **`0.0049`** | **`-91.19%`** (`11.3x`) | `-90.68%` | `-92.53%` | `100.00000%`, `gt1e3 = 0`, `maxAbs = 0.000610`, `0` NaNs |
| `1080_full_ground` (`1920x1080`, 60° FOV) | `0.0330` | **`0.0048`** | **`-85.45%`** (`6.9x`) | `-83.59%` | `-84.55%` | `100.00000%`, `gt1e3 = 0`, `maxAbs = 0.000732`, `0` NaNs |

(`ro_opt_f32` parity across all 5 scenes: `100.00000%` `<= 1e-3`, `gt1e3 = 0`, `maxAbs = 0.000061..0.000122`, `0` NaNs.)

## Verification

- `pnpm exec biome check packages/render/src/cloud-glory`: PASS (`4` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/cloud-glory/`: PASS (`1/1` file, `3/3` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/cloud-glory/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (`2/2` files, `2/2` tests; `1080p high` warm frame CPU `0.055 ms`, `f16 = true`, coalesced `readOnlyDepth` Early-Z sky=0 + ground glory PASS, `f32` fallback compile 0 errors)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
