# 2026-12-09 — `IceHaloPass` Phase-3 Apple Metal 3 Optimization (`?flags=ice-halo`)

- **Agent:** `[antigravity auto]` (`render-sky`)
- **Branch:** `antigravity/perf-736-render-ice-halo-f16-phase3-metal3`
- **Refs:** `#736`, `#2280` (Apple Metal 3 GPU frame-time budget & Phase-3 `shader-f16`)
- **Owned Files (`6` total, `0` outside scope):**
  - `packages/render/src/ice-halo/{ice-halo.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `docs/log/2026-12-09-perf-736-render-ice-halo-f16-phase3-metal3.md`

## Optimizations Landed

1. **Hollow 3D Tangent-Plane 24-Segment Annulus Strip (`ICE_HALO_VERTEX_COUNT = 50`, `topology: 'triangle-strip'`, `0` vertex buffers):**
   - Replaces the fullscreen triangle (`draw(3)`) with a hollow 24-segment spherical annulus where every vertex lies on the exact tangent plane `dot(ringDir, sunDir) == 1.0` at exact reversed-Z sky depth `z = 0.0` (`0.0 / w === 0.0` for all `w > 0`, with hardware clipping handling `w <= 0` cleanly on oblique grazing sun angles).
   - Eliminates rasterization of the entire `< 19.1°` dark solar interior (`cos > 0.946`) and all outer empty sky (`> 29.5°..36.9°`) before fragment shading while preserving hardware Early-Z (`depthCompare: 'equal'` at `z = 0.0`, `depthWriteEnabled: false`, `0` `discard`).
   - Because `dot(in.rayDir, sunDir) == 1.0` everywhere on the plane, `len2 = dot(in.rayDir, in.rayDir) == 1 / cosAngle^2` and `cosAngle = inverseSqrt(len2)`, allowing pre-`inverseSqrt` early-out for both angular bounds (`len2 > 1.5625 || len2 < 1.11979`) and below-horizon rays (`in.rayDir.z <= -0.025`).
2. **`phi`-Flared Parhelic Sundog Outer Profile:**
   - Keeps the top and bottom of the 22° circular ring tight at `cos = 0.870` (`~29.5°`) and flares outer annulus vertices out to `clamp(min(0.838, parCos - 0.092), 0.799, 0.838)` strictly on horizontal parhelic flanks when twin sundogs are active (`dogsActive && abs(cosPhi) > 0.34 && abs(elevWing) < 0.34`).
3. **Fragment ALU, Spatial Sundog Gate & Conditional `shader-f16` (`buildIceHaloShaderWgsl` + `pass.usesF16`):**
   - Moves `parRightAndFlag` into the vertex shader (`@interpolate(flat)`), eliminating per-pixel `inverseSqrt(dot(sunDir.xy, sunDir.xy))`.
   - Replaces `exp(-0.5 * (d / sigma)^2)` divisions with precomputed `-0.5 * LOG2E / sigma^2` constants + single-instruction Metal 3 `exp2(d * d * k)`.
   - Adds spatial sundog gate (`sideDot > 0.22 && abs(dElev) < 0.165`) skipping 4 `exp2` calls + 3 `smoothstep`s across ~85% of ring pixels where sundog intensity is zero.
   - Enables conditional `shader-f16` (`device.features?.has('shader-f16')`, pure-`f32` fallback for SwiftShader/non-f16) strictly on bounded color/dispersion/cirrus math while keeping ray & cosine geometry in full `f32`.
4. **Robustness Polish (`model.ts`, `pass.ts`):**
   - Positive-wrapped `timeS` (`((safeTime % 3600) + 3600) % 3600`) to avoid negative/`-0` phase on negative timestamps, and added `applySharedColorViewport(rp, w, h)` on the standalone render-pass fallback for dynamic-resolution parity.

## Apple Metal 3 Clock-Locked ABBA/BAAB Ablation Results

Measured on Apple Silicon Metal 3 (`vendor: 'apple', architecture: 'metal-3'`, `hasF16 = true`, `--enable-dawn-features=disable_timestamp_query_quantization`, zero-overlap 1-pass-per-submit `onSubmittedWorkDone` across `8` interleaved `A-B-B-A`/`B-A-A-B` quads = `16 A + 16 B` samples per pair, `REPS = 8` coalesced draws minus `0`-draw empty-pass overhead, `gpuErrors = []`, full-resolution `rgba16float` parity verified across all 6 scenes):

| Scene | `V0_base` (fullscreen `f32`) | `A/A` null (`paired`) | `V1_fs_f16` (FS `exp2`+`f16`) | `V2_tan24_f32` (hollow 24-gon `f32`) | `V3_tan24_f16` (hollow 24-gon `f16`) | **`V6_flare24_f16` (SHIPPED)** | Speedup (`V6` vs `V0`) | Full-Res Parity (`<= 1e-3`, `gt1e3`, `maxAbs`, `nans`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `S1_center_1080p` (low sun + twin sundogs) | `0.04684 ms` | `-0.50%` | `-20.83%` | `-51.52%` | `-56.62%` | **`0.01851 ms` (`-60.94%`)** | **`2.53x`** | `100.00000%`, `0`, `0.000732`, `0` |
| `S2_oblique_edge` (grazing `w <= 0` clip) | `0.03410 ms` | `+0.16%` | `-14.92%` | `-58.94%` | `-61.05%` | **`0.01285 ms` (`-62.48%`)** | **`2.65x`** | `100.00000%`, `0`, `0.000732`, `0` |
| `S3_zenith_nodog` (high sun, no sundogs) | `0.04357 ms` | `+0.21%` | `-9.44%` | `-60.78%` | `-64.40%` | **`0.01546 ms` (`-64.38%`)** | **`2.82x`** | `100.00000%`, `0`, `0.000488`, `0` |
| `S5_terrain_ez` (55% terrain Early-Z) | `0.03016 ms` | `-0.63%` | `-18.08%` | `-36.97%` | `-43.13%` | **`0.01577 ms` (`-47.46%`)** | **`1.91x`** | `100.00000%`, `0`, `0.000732`, `0` |
| `S6_wide_1440p` (`2560x1440` wide + sundogs) | `0.05987 ms` | `+0.26%` | `-19.80%` | `-44.31%` | `-49.32%` | **`0.02885 ms` (`-51.46%`)** | **`2.08x`** | `100.00000%`, `0`, `0.000610`, `0` |

*(Additional `S4_elev42_dogs` high-elevation sundog parity also verified `100.00000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 0.000610`, `nans = 0`; `V7_flare16_f16` was slightly slower/coarser on `S1`/`S2`/`S3` and rejected in favor of `V6_flare24_f16`.)*

## Verification

| Check | Command | Result |
| --- | --- | --- |
| Biome | `pnpm exec biome check packages/render/src/ice-halo/` | PASS (`4` files, `0` issues) |
| Typecheck | `pnpm --filter @arcward/render exec tsc --noEmit` | PASS (`0` errors) |
| Node unit + CPU budget | `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/ice-halo/` | PASS (`3/3`): `packIceHaloUniformsInto(64f)` **`0.0697 ms`** (`normalised=0.0697`, `factor=1.00`, Rule-9 `10x` cap `< 2.0 ms`) |
| Metal 3 browser + WGSL compile | `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ice-halo/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` | PASS (`2/2` files, `3/3` tests): warm 1080p CPU **`0.070 ms`**, standalone 1080p `f16=true` GPU **`p50=0.0487 ms p95=0.0495 ms`** (`n=16`, `sw=false`), `0` validation errors, `0` software skips |
| Repo invariants | `node --experimental-strip-types tools/check/src/cli.ts` | PASS (`repo checks passed`, all checks incl. `test-hygiene`) |
| Web production build | `pnpm --filter @arcward/web run build` | Verified post-rebase |
