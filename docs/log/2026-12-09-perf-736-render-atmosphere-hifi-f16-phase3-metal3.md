# Session log: `atmosphere-hifi` Phase 3 Apple Metal 3 & conditional `shader-f16` (`#736`, `#2280`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-atmosphere-hifi-f16-phase3-metal3` (`Refs #736, #2280`), rebased onto `origin/main` (`88229f58`, incl. `#2517`)

## What was done

1. **Shared conditional WGSL precision header ([`wgsl-precision.ts`](../../packages/render/src/atmosphere-hifi/wgsl-precision.ts)):**
   - Added `hifiPrecisionHeaderWgsl(useF16)` emitting `enable f16; alias ff16 = f16; alias fvec2..fvec4 = vec2..vec4<f16>;` when `device.features?.has('shader-f16')` is true, and `alias ff16 = f32; alias fvec2..fvec4 = vec2..vec4<f32>;` fallback otherwise.
   - Kept all WGSL literals free of `h` suffixes (`ff16(...)`, `fvec3(...)`) so identical `.wgsl` sources compile in both `f16` and `f32` modes without touching shared `common.wgsl` (`guards.test.ts` exact substring invariants preserved).

2. **`AtmosphereHifiApplyPass` ([`apply.wgsl`](../../packages/render/src/atmosphere-hifi/apply.wgsl), [`apply-pass.ts`](../../packages/render/src/atmosphere-hifi/apply-pass.ts)):**
   - Added `buildHifiApplyShaderWgsl(useF16)` (keeping `HIFI_APPLY_SHADER_WGSL = buildHifiApplyShaderWgsl(false)` for pure-`f32` fallback and tests) and selected `Boolean(device.features?.has('shader-f16'))` in `init()`.
   - Converted `froxelTex` sample unpacking and `T2` / `farScatter` / `nearTr` / `nearScat` / `totalT` / `totalInScatter` HDR aerial-perspective compositing to `ff16`/`fvec3`/`fvec4`, leaving distance unprojection, slab bounds, ring cylinder intersections, and extinctions strictly `f32`.
   - *Rejected after ablation:* changing `apply-pass.ts` depthStencil compare for early-Z (`apply-pass.ts` coalesces into depthless `sharedColorPass` `!shared.hasDepth`, and `guards.test.ts` / `lifecycle.test.ts` enforce `2` initialized pipelines).

3. **`HifiSkyPass` ([`hifi-sky.wgsl`](../../packages/render/src/atmosphere-hifi/hifi-sky.wgsl), [`hifi-sky-pass.ts`](../../packages/render/src/atmosphere-hifi/hifi-sky-pass.ts)):**
   - Added `buildHifiSkyShaderWgsl(useF16)` (keeping `HIFI_SKY_SHADER_WGSL = buildHifiSkyShaderWgsl(false)`), gated on `Boolean(device.features?.has('shader-f16'))` in `init()`.
   - Converted `hskyShadeInnerArch` surface albedo/water-mask/light-mix shading and `hskyArchOwnAir` limb emission terms (`archLimbCol * starCol * ...`) to `ff16`/`fvec3`/`fvec4` while keeping ray/cylinder intersection, O'Neill Option B window-band & mirror intersections (`#2517`), 72nd-power ocean Fresnel/specular (`spec`), `archAirDepth`, `hskyEvalStar`, `hskySampleNearAtmos`, and `starLayer` hashing strictly `f32`.
   - Added `override HSKY_IS_CAPPED: u32 = 2u;` (`0u`: uncapped rim ring, `1u`: capped O'Neill cylinder, `2u`: dynamic `wallOverR < -0.5` fallback), expanded `#pipelines` cache to `36` slots (`((lightKind * 3 + starMode) * 2 + (insideAir ? 1 : 0)) * 2 + (isCapped ? 1 : 0)`), eagerly compiled the same `4` async pipelines in `init()` using `initCapped = ring.ends === 'caps'`, and passed `(d[8] ?? 0) < -0.5` (`sky.shell.x`, `wallOverR`) in `encode()` (`0` steady-state heap allocations).

4. **`AtmosphereHifiPass` LUTs (`froxel.wgsl`, `lut-shaders.ts`) evaluated & kept in `f32`:**
   - Measured Metal 3 ABBA (`ablate-atmo-hifi-r5.mts`) and `rgba16float` LUT parity (`ablate-atmo-hifi-r6.mts`): converting `SkyView` (`192x96`) or `Froxel` (`32x16x32`) accumulation to `f16` introduced `1,920` `SkyView` texels (`maxAbs = 0.001953`) and up to `40` `Froxel` voxels (`maxAbs = 0.001465`) exceeding `1e-3` from `f16` 1-ULP quantization above `2.0` on HDR sky horizons, for negligible savings on `Froxel` (`0.016–0.023 ms`) and periodic `SkyView`. Kept shared LUT producers `100%` bit-exact in `f32`.

5. **Unit & guard tests ([`guards.test.ts`](../../packages/render/src/atmosphere-hifi/guards.test.ts)):**
   - Added coverage verifying `buildHifiApplyShaderWgsl(true/false)`, `buildHifiSkyShaderWgsl(true/false)`, absence of literal `h` suffixes in WGSL sources, conditional `shader-f16` selection vs `f32` fallback, and `HSKY_IS_CAPPED` specialization (`1` for `caps`, `0` for `rim`).

## Measurements (`apple metal-3`, `hasF16: true`, `gpuErrors: []`)

Method: split single-pass CB timestamps (`timestamp-query`, `6` warmup passes + `N = 24` interleaved ABBA `0,1,1,0` / `1,0,0,1` rounds) comparing `origin/main` (`88229f58`) vs `HEAD` via `verify-atmo-hifi-final.mts`:

| Scenario | `HifiSkyPass` (`base -> head`) | `HifiSky` med / paired | `ApplyPass` (`base -> head`) | `Apply` med / paired | `rgba16float` parity (`gt1e3Rel` / `maxAbs`) |
| --- | --- | --- | --- | --- | --- |
| `day_1440` (`2560x1440`) | `0.2661 -> 0.2388 ms` | **`-10.24%`** / **`-5.00%`** | `0.1279 -> 0.1231 ms` | **`-3.75%`** / **`-1.39%`** | `0` / `0.000015` |
| `sunset_1440` (`2560x1440`) | `0.2089 -> 0.1983 ms` | **`-5.07%`** / **`-4.97%`** | `0.1064 -> 0.1054 ms` | **`-0.90%`** / **`-1.19%`** | `0` / `0.000015` |
| `eclipse_1440` (`2560x1440`) | `0.2430 -> 0.2300 ms` | **`-5.35%`** / **`-3.89%`** | `0.1197 -> 0.1170 ms` | **`-2.23%`** / **`-1.06%`** | `0` / `0.000977` |
| `fly_high_1440` (`2560x1440`) | `0.2578 -> 0.2487 ms` | **`-3.52%`** / **`-3.97%`** | `0.1275 -> 0.1229 ms` | **`-3.63%`** / **`-1.71%`** | `2` / `0.001465` |
| `night_1440` (`2560x1440`) | `0.2148 -> 0.2040 ms` | **`-5.02%`** / **`-4.97%`** | `0.1187 -> 0.1182 ms` | **`-0.46%`** / **`-1.35%`** | `0` / `0.000244` |
| `day_1080` (`1920x1080`) | `0.1701 -> 0.1609 ms` | **`-5.44%`** / **`-4.83%`** | `0.0667 -> 0.0658 ms` | **`-1.25%`** / **`-0.38%`** | `0` / `0.000977` |
| `oneill_banded_1440` (`2560x1440`) | `0.3559 -> 0.3471 ms` | **`-2.46%`** / **`-2.22%`** | `0.1357 -> 0.1322 ms` | **`-2.64%`** / **`-1.92%`** | `0` (`gt1Lsb: 0`) / `0.000244` |

SwiftShader (`--swift`, `hasF16: false`, `gpuErrors: []`): **`bitDiffs: 0, gt1Lsb: 0, gt1e3Abs: 0, gt1e3Rel: 0, maxAbs: 0`** across all `7/7` scenes.

## Checks verified

- `pnpm exec biome check packages/render/src/atmosphere-hifi/` -> `Checked 26 files in 40ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/` -> **6/6 files, 32/32 tests PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts` -> **1/1 file, 9/9 tests PASS** (`atmo-hifi CPU per frame (software WebGPU): 0.800 ms`, `golden seam-128x72: 0.02% pixels differ`)
- `node tools/check/src/cli.ts` -> PASS
- `pnpm --filter @arcward/web build` -> PASS (`1417` modules)
