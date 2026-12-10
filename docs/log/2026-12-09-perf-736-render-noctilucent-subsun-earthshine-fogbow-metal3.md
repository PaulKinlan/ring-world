# 2026-12-09 — Phase-4 Metal 3 X-Ray & Optimization: `NoctilucentCloudsPass`, `ArchEarthshinePass`, `FogBowPass`, `SubsunGlintPass`

**Tool / Model:** Antigravity (`light`, `gemini-4-neon-high`)
**Branch:** `antigravity/perf-736-render-noctilucent-subsun-earthshine-fogbow-metal3`
**Refs:** `#736`, `#2280`

## Methodology

- Real Apple Metal 3 hardware GPU (`shader-f16: true`, `timestamp-query: true`, `gpuErrors: []`, `loadOp: 'load'` matching `sharedColorPass`) using production-exact `model.ts` uniform packers (`0` edits to `model.ts`).
- `12`-pair interleaved ABBA (`K = 16` draws/slot) at both `2560x1440` and `1920x1080` across both `live_f16` and `fallback_f32`, plus full `rgba16float` readback parity (`>= 99.99% <= 1e-3`, `0` NaNs) against unmodified `origin/main` shaders.
- Every kept change meets `>= 5%` verified Metal 3 speedup at **`100.0000% <= 1e-3` (`gt1 = 0`, `0` NaNs)**.

## Kept Optimizations & Hygiene

1. **`NoctilucentCloudsPass` (`packages/render/src/noctilucent-clouds/{noctilucent-clouds.wgsl,pass.ts,pass.test.ts}`):**
   - Added `override NC_HW_DEPTH: bool = false;` with non-DCE VS `textureDimensions(depthTex, 0)` clip guard (`binding 1` visibility `VERTEX | FRAGMENT`) and sequential `ro-depth` pipeline (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, `NC_HW_DEPTH: 1`), preserving software `sceneDepth > 1e-6` depthless fallback.
   - Replaced all 6 `discard;` exits with `return vec4<f32>(0.0);` (exact no-op under `one + one` additive blend), unlocking full Metal 3 hardware Early-Z.
   - Hoisted solar-aligned `localRay = vec3<f32>(cosAz * cosE, sinAz * cosE, sinE)` in VS (exact after normalize, eliminating `2x dot2` per fragment).
   - *Rejected in R1:* Moving `sin(sx * 4.6 - sy * 3.1)` into `f16` drifted to `96.09%` (`maxAbs = 1.44e-2`) -> reverted cleanly.
   - *Hygiene:* Added 5-arg `applySharedColorViewport` + `typeof ctx.encoder.beginRenderPass !== 'function'` guard on standalone fallback.

2. **`ArchEarthshinePass` (`packages/render/src/arch-earthshine/{arch-earthshine.wgsl,pass.ts,pass.test.ts}`):**
   - Added `override AE_HW_DEPTH: bool = false;` with non-DCE VS `textureDimensions(depthTex, 0)` clip guard (`binding 1` & `binding 2` visibility `VERTEX | FRAGMENT`) and sequential `ro-depth` pipeline (`depthCompare: 'greater-equal'`, `AE_HW_DEPTH: 1`), preserving software `sceneDepth > 1e-6` depthless fallback.
   - Interpolated `rawDir` from VS, replaced `atan2` + 3 per-pixel trig calls with zero-`atan2` Chebyshev harmonics (`4a / 7a / 9a`) + VS-hoisted `@interpolate(flat)` phase trig, replaced `2x exp` with `exp2`, and narrowed shading ALU to `ae_f`/`ae_vec3` (preserving pure-`f32` fallback).
   - *Rejected in R1:* Projected 96-quad ribbon mesh (`AE3`) was slower than `AE2` (`draw(3)`) on `horizon_50` (`0.0501` vs `0.0488 ms`) -> kept `draw(3)` `AE2`.
   - *Hygiene:* Added `!ctx.frameUniforms` & `typeof ctx.encoder.beginRenderPass !== 'function'` guards; scrubbed external-IP comments in `arch-earthshine.wgsl`.

3. **`FogBowPass` (`packages/render/src/fog-bow/{fog-bow.wgsl,pass.ts,pass.test.ts}`):**
   - Replaced full-screen triangle (`draw(3)`) with a tight 48-quad projected 3D anti-solar annular ring mesh (`FOG_BOW_VERTEX_COUNT = 288`, `theta in [24.0°, 47.8°]` safely enclosing `cosAnti in [0.69, 0.90]` across all chord sag).
   - Added `override FB_HW_DEPTH: bool = false;` with non-DCE VS `textureDimensions(depthTex, 0)` clip guard and `ro-depth` pipeline (`depthCompare: 'less'` at `z = 1e-6 * vFwd`, rejecting 100% of empty open-sky pixels before FS).
   - Replaced `atan2(dir.y, dir.x)` + `sin(4*az + ...)` with zero-`atan2` Chebyshev `sin4Az` + VS `@interpolate(flat)` phase trig and `3x exp` -> `3x exp2` in `fb_f`/`fb_vec3`, keeping `thetaDeg` in `f32` (fixing R1's `99.74%` `f16` angle quantization to **`100.0000%`, `gt1 = 0`**).
   - *Hygiene:* Added `typeof ctx.encoder.beginRenderPass !== 'function'` standalone guard.

4. **`SubsunGlintPass` (`packages/render/src/subsun-glint/{subsun-glint.wgsl,pass.ts,pass.test.ts}`):**
   - Replaced AABB screen quad (`draw(6)`) with a tight 16-gon projected cone-cap mesh (`SUBSUN_GLINT_VERTEX_COUNT = 48`, `17.5°` radius safely enclosing `SG_OUTER_COS_MIN = 0.9583`).
   - Added `override SG_HW_DEPTH: bool = false;` with non-DCE VS `textureDimensions(depthTex, 0)` clip guard and `ro-depth` pipeline (`depthCompare: 'greater'` at `z = min(nearM / minDist, 0.9999) * vFwd`, killing near foreground `<= 180 m` in HW Early-Z while passing open sky & distant `> 180 m`).
   - Hoisted `rawDir`, `pearlGold`, `wingIvory`, and wrapped `animPhases` into VS; simplified `dx = dot(rd, azRight)` / `dy = dot(rd, colUp)` via strict orthonormality; moved core/column/wings/tint/clamp ALU to `sgf16`/`sgvec3` while keeping `shimmerA`/`shimmerB` trig arguments in `f32` (`maxAbs` improved from `9.77e-4` to `7.32e-4`, `100.0000%`, `gt1 = 0`).
   - *Hygiene:* Added `typeof ctx.encoder.beginRenderPass !== 'function'` standalone guard.

## Final Live-Tree Apple Metal 3 Results (`origin/main` vs Live Worktree)

| Pass | Resolution | Mode | Depth Scene | Baseline (ms) | Live (ms) | Delta | `rgba16float` Parity (`<= 1e-3`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `NoctilucentClouds` | 1440p | `live_f16` | `sky_open` | 0.0712 | 0.0630 | **-10.73%** | **100.0000%** (`gt1=0, max=0.00e+0`) |
| `NoctilucentClouds` | 1440p | `live_f16` | `horizon_50` | 0.0659 | 0.0399 | **-39.11%** | **100.0000%** (`gt1=0, max=0.00e+0`) |
| `NoctilucentClouds` | 1440p | `fallback_f32` | `sky_open` / `horizon_50` | 0.0861 / 0.0651 | 0.0818 / 0.0405 | **-5.61% / -37.52%** | **100.0000%** (`gt1=0, max=0.00e+0`) |
| `NoctilucentClouds` | 1080p | `live_f16` / `f32` | `sky_open` / `horizon_50` | 0.0396 / 0.0354 | 0.0349 / 0.0225 | **-11.10% / -35.74%** (`f32`: `-10.71% / -35.51%`) | bit-exact |
| `ArchEarthshine` | 1440p | `live_f16` | `sky_open` | 0.1231 | 0.1051 | **-21.11%** | **100.0000%** (`gt1=0, max=4.88e-4`) |
| `ArchEarthshine` | 1440p | `live_f16` | `horizon_50` | 0.0899 | 0.0494 | **-44.99%** | **100.0000%** (`gt1=0, max=4.88e-4`) |
| `ArchEarthshine` | 1440p | `fallback_f32` | `sky_open` / `horizon_50` | 0.1053 / 0.0912 | 0.0849 / 0.0566 | **-19.38% / -37.95%** | **100.0000%** (`gt1=0, max=6.10e-5`) |
| `ArchEarthshine` | 1080p | `live_f16` / `f32` | `sky_open` / `horizon_50` | 0.0590 / 0.0509 | 0.0430 / 0.0290 | **-27.08% / -43.20%** (`f32`: `-19.24% / -35.06%`) | 100.0000% |
| `FogBow` | 1440p | `live_f16` | `valley_50` | 0.0701 | 0.0234 | **-67.62%** | **100.0000%** (`gt1=0, max=3.66e-4`) |
| `FogBow` | 1440p | `live_f16` | `all_valley` | 0.0547 | 0.0177 | **-67.67%** | **100.0000%** (`gt1=0, max=3.66e-4`) |
| `FogBow` | 1440p | `fallback_f32` | `valley_50` / `all_valley` | 0.0554 / 0.0553 | 0.0188 / 0.0188 | **-65.86% / -66.00%** | **100.0000%** (`gt1=0, max=1.22e-4`) |
| `FogBow` | 1080p | `live_f16` / `f32` | `valley_50` / `all_valley` | 0.0417 / 0.0316 | 0.0129 / 0.0112 | **-63.02% / -64.78%** (`f32`: `-63.37% / -63.19%`) | 100.0000% |
| `SubsunGlint` | 1440p | `live_f16` | `distant_800m` | 0.0942 | 0.0663 | **-29.90%** | **100.0000%** (`gt1=0, max=7.32e-4`, edge-clip `37,394 px` `100%`) |
| `SubsunGlint` | 1440p | `live_f16` | `fg50_40m` | 0.0780 | 0.0372 | **-50.97%** | **100.0000%** (`gt1=0, max=7.32e-4`) |
| `SubsunGlint` | 1440p | `fallback_f32` | `distant_800m` / `fg50_40m` | 0.0356 / 0.0409 | 0.0308 / 0.0161 | **-24.74% / -45.95%** | **100.0000%** (`gt1=0, max=2.44e-4`) |
| `SubsunGlint` | 1080p | `live_f16` / `f32` | `distant_800m` / `fg50_40m` | 0.0150 / 0.0119 | 0.0107 / 0.0067 | **-28.24% / -43.21%** (`f32`: `-20.84% / -32.21%`) | 100.0000% |

## Verification

- `biome check` (`8/8` `.ts` files): **PASS** (`0` diagnostics).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/noctilucent-clouds/ src/arch-earthshine/ src/fog-bow/ src/subsun-glint/`: **`4/4` files, `22/22` tests PASS**.
- Real Apple Metal 3 `CI=1 vitest run --project chromium-isolated --no-file-parallelism` (`noctilucent-clouds`, `arch-earthshine`, `fog-bow`, `subsun-glint`, `wgsl-compile`): **`5/5` files, `9/9` tests PASS** in `3.05s` (`f16=true, sw=false`, `noctilucent-clouds p50=0.1672 ms`, `fog-bow CPU=0.075 ms`, `arch-earthshine CPU=0.055 ms`, `subsun-glint CPU=0.080 ms`).
- `node tools/check/src/cli.ts`: **`17/17` guards PASS**.
- `pnpm --filter @arcward/web run build`: **PASS**.
- `#8544` IP cleanliness grep: **`IP_CLEAN`** (`0` hits).
