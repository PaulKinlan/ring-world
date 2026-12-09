# 2026-12-09 — `WaterfallsPass` Phase 2 Apple Metal 3 Optimization (`#736`, `#2280`)

**Tool / model:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
**Branch:** `antigravity/perf-736-render-waterfalls-phase2-metal3` (from `origin/main@363de0d1`)
**Scope:** `packages/render/src/waterfalls/{pass.ts,waterfalls.wgsl,pass.test.ts}` + this log.

---

## Summary of Changes

1. **Pipeline `override` specialization (`waterfalls.wgsl`, `pass.ts`):**
   - Added WGSL overrides `WF_HAS_DEPTH: bool = true`, `WF_HAS_ATMOS: bool = true`, and `WF_SUN_LIT: bool = true` gating `sampleDepthRaw`, `waterfallAtmosAt`, `fsRibbon` GGX specular / back-scattering, and `fsVolume` / `fsBillboard` HG phase shading.
   - `WaterfallsPass.init()` compiles the exact `3` base pipelines (`(true, true, true)`) with zero added `init()` latency (`#specPipes[3]` cached), while `#warmSpecTriplet(specKey, hasAtmos, sunLit)` lazily compiles secondary vacuum/night combinations (`specKey = (hasAtmos ? 2 : 0) | (sunLit ? 1 : 0)`) asynchronously with `#initToken` stale/destroy protection and zero steady-state per-frame `encode()` allocations.
   - `#anyDrawnFeatureSunLit()` guarantees `WF_SUN_LIT = false` only when both the camera and every culled visible waterfall (`absLipS, f.u`) have `sunVisible <= 1e-4`, preserving sunlight on 200 km distant rim cascades when the camera sits in shadow.
2. **Conditional `shader-f16` (`pass.ts`):**
   - `buildWaterfallsShaderWgsl(useF16)` enables `enable f16;` and uses `f16` on `fsRibbon` normalized `dot(pertN, L)`, `dot(pertN, V)`, and Schlick Fresnel `(1 - ndotv)^3 * (1 - 0.72 * foamMask)` when `device.features?.has?.('shader-f16')` is true, falling back cleanly to `WATERFALLS_SHADER_WGSL` (`f32`) when `shader-f16` is absent (e.g. SwiftShader / mock devices).
3. **Ray-marched mist volume active cylinder & loop trims (`waterfalls.wgsl` `fsVolume`):**
   - Analytically intersected the view ray against the inscribed cylinder (`r^2 < 0.8836, |z| < 0.96`) to narrow loop indices `[iStart..iEnd]` while keeping exact `dt` and `jitter` sample phases.
   - Added `hasSceneDepth = rawD > 0.0` + `noDepthClamp` skip for sky/unoccluded depth steps, hoisted linear `billowPos` and `depthRamp` increments outside the loop, split `isRim` branching cleanly, guarded `shapeScaled <= 0.002` before `fbm2W`, and factored constant `mistBaseCol` out of the inner accumulation loop (`accumWeight += scatterWt * ...; accumLight = mistBaseCol * accumWeight;`).
4. **Billboard & ribbon shader trims (`waterfalls.wgsl`):**
   - Moved billboard noise UV rotation/scale/drift (`localAndDrift.zw`), `sunPhaseScale`, and `baseLitColor` out of `fsBillboard` into `vsBillboard`, skipped `dist2`/`inverseSqrt`/`rd` when `rawD <= 0.0 && !(WF_SUN_LIT && sunVis > 1e-4)`, and rewrote `hgPhaseW` using `inverseSqrt` (`0.25 / WF_PI * invS^3`) without `sqrt` + division.
   - In `fsRibbon`, moved `dist2`/`invDist`/`V` after the `isDry` early return and discarded `isDry` fragments with `a <= 0.003` before `fbm2W`.
5. **TBDR depth-fence ablation finding (`#5060`):**
   - Tested adding `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` + a 1-vertex `textureLoad(depthTex, vec2<i32>(0), 0)` fence in a paired `DepthWriter -> WaterfallsPass` benchmark on Apple Metal 3. Keeping `visibility: GPUShaderStage.FRAGMENT` outperformed the vertex fence on both `WaterfallsPass` and total frame time (`dense_hero_1440`: `-17.56%` vs `-15.36%` total; `dense_laptop_1080`: `-6.47%` vs `-5.24%` total), so `depthTex` remains `FRAGMENT`-only.

---

## Measurements

### 1. Sub-pass Apple Metal 3 X-Ray (`ablate-waterfalls-r2.mjs`, `2560x1440` / `1920x1080`, `n=12`)

| Scene | All | Ribbon | Secondary (`Volume` / `Billboard`) |
| --- | --- | --- | --- |
| `dense_hero_1440` (`high`) | `1.4875 ms` | `0.5231 ms` | `1.0157 ms` (`volume`) |
| `dense_laptop_1080` (`low`) | `0.7758 ms` | `0.3043 ms` | `0.4864 ms` (`billboard`) |
| `rim_hero_1440` (`high`) | `0.0398 ms` | `0.0390 ms` | `0.0389 ms` (`volume`) |

### 2. Selected Isolated Metal 3 Ablations (interleaved ABBA, `n=24`, `2560x1440` / `1920x1080`)

| Candidate | Scene / Stage | Baseline -> Candidate | Delta | `gt1Lsb` | `maxAbs` |
| --- | --- | --- | --- | --- | --- |
| `WF_HAS_DEPTH/ATMOS/SUN_LIT` overrides (`R1`) | `dense_hero_1440` | `1.4869 -> 1.3741 ms` | **`-7.59%`** | `0` | `0` |
| Inscribed cylinder + loop trims (`R2_volExp`) | `dense_hero_1440` (`volume`) | `1.0180 -> 0.7562 ms` | **`-25.71%`** | `0` | `0.000977` |
| Billboard VS hoist (`billHoist_1080_bill`) | `dense_laptop_1080` (`billboard`) | `0.4850 -> 0.4440 ms` | **`-8.46%`** | `0` | `0.000977` |
| Combined + scalar accum (`r4F16Safe`) | `dense_hero_1440` | `1.6655 -> 1.3741 ms` | **`-17.50%`** | `0` | `0.000977` |

*(Rejected `hash4CornersW` SIMD hash rewrite: `fract` wrap produced `maxAbs = 0.956055` and `-0.34%` noise-floor delta; rejected full-fragment `f16` noise/HDR accumulation: `maxAbs = 0.006836`, `1589` `gt1Lsb` pixels; rejected `edgeTaper >= 0.22` select in `fsRibbon`: `+1.58%`..`+3%` register pressure.)*

### 3. Final `origin/main` vs `HEAD` Verification (`verify-waterfalls-final.mjs`, `n=24`)

#### Apple Metal 3 (`hasTS=true`, `hasF16=true`, `gpuErrors=[]`)

| Scene | `origin/main` | `HEAD` | Delta | `drawnPx` | `gt1e3` | `gt1Lsb` | `maxAbs` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `dense_hero_1440` | `1.4865 ms` | `1.3014 ms` | **`-12.45%`** | `1,788,226` | `0` | `0` | `0.000977` |
| `dense_laptop_1080` | `0.7798 ms` | `0.7397 ms` | **`-5.15%`** | `1,012,198` | `0` | `0` | `0.000977` |
| `dense_night_1440` | `1.5241 ms` | `1.2618 ms` | **`-17.21%`** | `1,775,840` | `0` | `0` | `0.000183` |
| `cataract_hero_1440` | `0.0854 ms` | `0.0759 ms` | **`-11.10%`** | `54,498` | `10` | `0` | `0.001953` |
| `rim_hero_1440` | `0.0402 ms` | `0.0402 ms` | `-0.15%` | `21` | `0` | `0` | `0` |

#### SwiftShader (`hasTS=true`, `hasF16=false` `f32` fallback, `gpuErrors=[]`)

| Scene | `origin/main` | `HEAD` | Delta | `gt1Lsb` | `maxAbs` |
| --- | --- | --- | --- | --- | --- |
| `dense_hero_1440` | `505.9666 ms` | `324.3475 ms` | **`-35.90%`** | `0` | `0.001953` |
| `dense_laptop_1080` | `63.9352 ms` | `65.9040 ms` | `+3.08%` | `0` | `0.000977` |
| `dense_night_1440` | `493.2078 ms` | `154.7021 ms` | **`-68.63%`** | `0` | `0.000488` |
| `cataract_hero_1440` | `38.4713 ms` | `30.5573 ms` | **`-20.57%`** | `0` | `0` |
| `rim_hero_1440` | `44.0044 ms` | `44.2912 ms` | `+0.65%` | `0` | `0` |

---

## Verification Checklist

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts` (Metal 3): **`1/1` file, `5/5` tests PASS** (`golden src/waterfalls/__golden__/waterfalls-128x72.json: 0.00% pixels differ`).
- `pnpm exec biome check packages/render/src/waterfalls/pass.ts packages/render/src/waterfalls/pass.test.ts docs/log/2026-12-09-perf-736-render-waterfalls-phase2-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/` (`7/7` files, `37/37` tests)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
