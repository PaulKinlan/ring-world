# 2026-12-09 — Phase-4 Metal 3 Early-Z + `f16` Optimization: `anticrepuscular-rays` + `airglow-limb`

**Author / Tool:** `[antigravity gemini-flash-next]` (`render-terrain`, `#9404` Step 2)  
**Branch:** `antigravity/perf-736-render-anticrepuscular-airglow-metal3`  
**Scope:** Strictly `packages/render/src/anticrepuscular-rays/{anticrepuscular-rays.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/airglow-limb/{airglow-limb.wgsl,pass.ts,pass.test.ts}`, and this log (`0` edits to `packages/render/src/index.ts`, `packages/core`, `model.ts`, `types.ts`, or `pnpm-lock.yaml`).

---

## Summary of Changes

1. **`AnticrepuscularRaysPass` (`anticrepuscular-rays.wgsl` + `pass.ts`):**
   - Added `override AR_HW_DEPTH: bool = false;` with `AR_HW_DEPTH = 0` (`depthless`) and `AR_HW_DEPTH = 1` (`ro-depth`, `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`) pipelines built sequentially via `createRenderPipelineCompat` so hardware Early-Z rejects occluded foreground depth (`> 1e-6`) before fragment execution when depth is read-only.
   - Kept explicit `let depthDims = vec2<i32>(textureDimensions(depthTex, 0))` in `vs` (`outZ = select(select(0.0, 1e-6, AR_HW_DEPTH), 2.0, inactive)`) to avoid the ~3x Metal 3 `readOnlyDepth` stall (`-55.81%` with VS `depthTex` vs `-4.89%` without it), and expanded BGL bindings `0`, `1`, and `2` to `SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT`.
   - Reconstructed `rawDir` and hoisted uniform-only `warmCol` and harmonic phase `cos`/`sin` (`sc12`, `sc3`) into flat VS varyings (`@interpolate(flat)`), and replaced fragment `atan2(v, u)` + `sin(7*a)` / `cos(11*a)` / `sin(17*a)` with a 6-complex-multiply unit-complex Chebyshev ladder `{2, 4, 6, 7, 11, 17}` in `f32` followed by `ar_f`/`ar_vec3` (`f16`) shading (`100.000000% <= 1e-3`; keeping the 17th-power complex ladder in `f32` prevented the `471`/`273`-pixel `maxAbs = 0.001465` drift measured when evaluated directly in `f16`).
   - Added standalone `depthReadOnly: true` attachment, 5-arg `applySharedColorViewport(encoder, targetW, targetH, ctx.width, ctx.height)` on both coalesced and standalone draws inside nested `try/finally`, `!ctx?.view || !ctx.frameUniforms || !ctx.depthView` and standalone target/`beginRenderPass` guards, `#depthAttachment.view` teardown cleanup, and consolidated `encode()` `performance.now()` tracking to a single `try/finally` pair (`2` calls vs prior `6`).

2. **`AirglowLimbPass` (`airglow-limb.wgsl` + `pass.ts`):**
   - Added `override AG_HW_DEPTH: bool = false;` with sequential `depthless` (`AG_HW_DEPTH = 0`) and `ro-depth` (`AG_HW_DEPTH = 1`, `greater-equal`) pipelines, VS `textureDimensions(depthTex, 0)` scheduling fix (`-56.72%` with vs `-5.85%` without), and `VERTEX | FRAGMENT` visibility on bindings `0`, `1`, and `2`.
   - Replaced the fullscreen triangle (`draw(3, 1)`) with a tight integer-pixel-snapped 2-triangle horizon quad (`AIRGLOW_LIMB_VERTEX_COUNT = 6`) computed in VS using exact corner norm upper bound `maxLen` over `[-1, 1]^2` (`dir.z in [-0.02, 0.32]`, falling back to `[-1, 1]` when `abs(uy) <= 0.05` and clipping offscreen `rawY0 >= rawY1` to zero fragments at high/zenith pitch).
   - Hoisted `rawDir` and flat azimuth wave phase (`lonSC`) into VS, replaced fragment `atan2(dir.y, dir.x)` + `sin(5*az)` with a 3-multiply Chebyshev ladder `{2, 4, 5}`, converted both `exp(...)` terms to `exp2(... * 1.4426950)`, and shaded downstream in `ag_f`/`ag_vec3` (`f16`).
   - Hardened standalone `depthReadOnly: true` attachment, 5-arg `applySharedColorViewport` on both paths inside nested `try/finally`, `!isCoalesced` target/`beginRenderPass` guard, and `#depthAttachment.view` teardown cleanup.

---

## Measured Apple Metal 3 Results (`xray-2sky-r1.mts`)

- **Device:** Apple `metal-3`, `hasF16: true`, `hasTimestamp: true`, `errors: []`, `--dry` & `--swift` pre-verified (`errors: []`, `100.000000% <= 1e-3`).
- **Setup:** `n = 48` paired ABBA frames (`batch = 32` draws/pass after 6 warmup frames) over `65%` open sky / `35%` occluded `depth = 0.25`; parity vs live `origin/main` `rgba16float` and pure `f32`.

### `AnticrepuscularRaysPass` (`yaw = Math.PI, pitch = 0.3, fovRad = 1.05`)

| Resolution / Path | Variant | Baseline IQM (ms) | Opt IQM (ms) | Δ p10 | Δ p50 | Δ IQM | Paired Med | % <= 1e-3 (live / f32) | maxAbs | gt1e3 / occBleeds / NaN |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `2560x1440` `ro_f16` (no VS depthTex) | `ro_hw_novs` | 0.2865 | 0.2725 | -20.66% | -8.21% | -4.89% | -4.90% | 100% / 100% | 0.000122 | 0 / 0 / 0 |
| `2560x1440` `ro_f16` (VS depthTex only) | `ro_hw_vs` | 0.2134 | 0.0943 | -30.81% | -55.79% | -55.81% | -46.12% | 100% / 100% | 0.000122 | 0 / 0 / 0 |
| **`2560x1440` `ro_f16` (shipped)** | **`ro_cheb_f32_f16out`** | **0.2035** | **0.0833** | **-38.90%** | **-58.82%** | **-59.07%** | **-53.28%** | **100% / 100%** | **0.000488** | **0 / 0 / 0** |
| **`1920x1080` `ro_f16` (shipped)** | **`ro_cheb_f32_f16out`** | **0.1147** | **0.0473** | **-38.57%** | **-58.73%** | **-58.76%** | **-50.71%** | **100% / 100%** | **0.000488** | **0 / 0 / 0** |
| `2560x1440` `ro_f32` fallback | `ro_cheb_puref32` | 0.2136 | 0.0928 | -32.85% | -56.53% | -56.55% | -47.36% | 100% / 100% | 0.000122 | 0 / 0 / 0 |
| `1920x1080` `ro_f32` fallback | `ro_cheb_puref32` | 0.1209 | 0.0527 | -32.52% | -56.41% | -56.41% | -47.07% | 100% / 100% | 0.000122 | 0 / 0 / 0 |
| `2560x1440` `dl_f16` (depthless) | `dl_cheb_f16` | 0.3013 | 0.2947 | -9.63% | -3.69% | -2.19% | -2.18% | 100% / 100% | 0.000488 | 0 / 0 / 0 |
| `1920x1080` `dl_f16` (depthless) | `dl_cheb_f16` | 0.1704 | 0.1668 | -9.86% | -3.58% | -2.11% | -2.17% | 100% / 100% | 0.000488 | 0 / 0 / 0 |
| `2560x1440` `ro_f16` (rejected f16 Cheb) | `ro_cheb_f16` | 0.1956 | 0.0765 | -43.82% | -60.87% | -60.89% | -53.94% | 99.987% / 99.987% | 0.001465 | 471 / 0 / 0 |

Extra `320x180` camera checks (`ro_cheb_f32_f16out`): glancing (`yaw = Math.PI * 0.45, pitch = 0.2`) and zoomed (`fovRad = 0.35`): `100% <= 1e-3`, `gt1e3 = 0`, `occBleeds = 0`, `nans = 0`, `maxAbs = 0.000488` / `0.000366`.

### `AirglowLimbPass` (`yaw = 0.35, pitch = 0.09, fovRad = 0.9`)

| Resolution / Path | Variant (verts) | Baseline IQM (ms) | Opt IQM (ms) | Δ p10 | Δ p50 | Δ IQM | Paired Med | % <= 1e-3 (live / f32) | maxAbs | gt1e3 / occBleeds / NaN |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `2560x1440` `ro_f16` (no VS depthTex) | `ro_hw_novs` (3) | 0.1642 | 0.1546 | -24.44% | -9.74% | -5.85% | -5.81% | 100% / 100% | 0.000244 | 0 / 0 / 0 |
| `2560x1440` `ro_f16` (VS depthTex only) | `ro_hw_vs` (3) | 0.1227 | 0.0531 | -34.09% | -56.50% | -56.72% | -47.78% | 100% / 100% | 0.000244 | 0 / 0 / 0 |
| `2560x1440` `ro_f16` (fullscreen opt) | `ro_full_f16` (3) | 0.1137 | 0.0448 | -44.36% | -60.63% | -60.60% | -53.94% | 100% / 100% | 0.000488 | 0 / 0 / 0 |
| **`2560x1440` `ro_f16` (shipped quad)** | **`ro_quad_f16` (6)** | **0.1078** | **0.0379** | **-52.76%** | **-64.75%** | **-64.84%** | **-59.77%** | **100% / 100%** | **0.000488** | **0 / 0 / 0** |
| **`1920x1080` `ro_f16` (shipped quad)** | **`ro_quad_f16` (6)** | **0.0613** | **0.0219** | **-51.88%** | **-64.33%** | **-64.27%** | **-59.03%** | **100% / 100%** | **0.000488** | **0 / 0 / 0** |
| `2560x1440` `ro_f16` (4-col strip) | `ro_strip_f16` (24) | 0.1072 | 0.0374 | -53.51% | -65.11% | -65.11% | -60.24% | 100% / 100% | 0.000488 | 0 / 0 / 0 |
| `2560x1440` `ro_f32` fallback | `ro_quad_f32` (6) | 0.1144 | 0.0438 | -46.22% | -61.66% | -61.71% | -55.41% | 100% / 100% | 0.000244 | 0 / 0 / 0 |
| `1920x1080` `ro_f32` fallback | `ro_quad_f32` (6) | 0.0652 | 0.0253 | -45.18% | -61.20% | -61.20% | -54.70% | 100% / 100% | 0.000244 | 0 / 0 / 0 |
| `2560x1440` `dl_f16` (depthless) | `dl_quad_f16` (6) | 0.1599 | 0.1473 | -30.58% | -12.53% | -7.88% | -7.85% | 100% / 100% | 0.000488 | 0 / 0 / 0 |
| `1920x1080` `dl_f16` (depthless) | `dl_quad_f16` (6) | 0.0915 | 0.0843 | -29.27% | -11.92% | -7.87% | -7.85% | 100% / 100% | 0.000488 | 0 / 0 / 0 |

Extra `320x180` camera checks (`quad` `vc = 6`): zoomed (`fovRad = 0.314`), high pitch (`pitch = 0.48`), and zenith (`pitch = 1.45`): `100% <= 1e-3`, `gt1e3 = 0`, `occBleeds = 0`, `nans = 0`, `maxAbs <= 0.000488`.

---

## Verification

- `./node_modules/.bin/biome check --write --vcs-enabled=false`: `4` files checked, `0` issues.
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
- `./node_modules/.bin/vitest run --root packages/render --project node src/anticrepuscular-rays src/airglow-limb`: `2/2` files, `14/14` tests PASS.
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated --no-file-parallelism src/anticrepuscular-rays/pass.browser.test.ts src/airglow-limb/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `3/3` files, `5/5` tests PASS (`2.17s`; `f16=true, software=false`; `anticrepuscular-rays` 1080p high CPU encode `p50=0.0100 ms, p95=0.0100 ms`; `airglow-limb` `norm=0.0187 ms/frame`).
- `(cd apps/web && ../../node_modules/.bin/vite build)`: PASS (`1,879` modules).
- `tools/check`: `0` errors in any modified file (`18` pre-existing `origin/main` errors only in unrelated `upper-sprites/pass.ts`, `ring-minimap/boot.ts`, `ringworld-flight/tools-dock.ts`, `soaring-hud/boot.ts`).
- `#8544` IP scan across both pass directories and log: `0` hits.
