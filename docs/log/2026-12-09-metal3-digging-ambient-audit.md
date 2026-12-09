# 2026-12-09 — Real Apple Metal 3 Hardware Audit & Optimization: `DiggingPass` & `AmbientPass`

**Tool / Model:** `[antigravity gemini-flash-next]` (`render-sky`)  
**Branch:** `antigravity/perf-render-digging-ambient-metal3`  
**Scope:** `packages/render/src/digging/digging.wgsl`, `packages/render/src/ambient/{gtao.wgsl,ambient-at.wgsl}` (`0` edits to `ambient/*.browser.test.ts`, `digging/pass.browser.test.ts`, `workbench.ts`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

---

## Summary of Changes

### 1. `packages/render/src/digging/digging.wgsl`
- **Vectorized periodic 64-tile noise (`digNoise1Grad`, `digHash24`, `digNoise2Grad`, `digNoise2Val`):**
  - Replaced `2` scalar `digHash11` calls in `digNoise1Grad` with one 2-lane `vec2<f32>` hash after a single `mod64` wrap.
  - Extracted shared `digHash24(i: vec2<f32>)` evaluating all 4 integer cell corners in one `vec4<f32>` SIMD pass. It writes the `dot(p3, p3.yzx + 33.33)` of scalar `digHash21` as an explicit sum, so the compiler may fuse it differently: close, but not guaranteed bit-identical.
  - Added value-only `digNoise2Val(p: vec2<f32>)` built on `digHash24` for `digSurfaceRoughness` (`fsPrepass`) and `digFoundationDetail` alloy brush grain (`microFade`), skipping unused `du` gradient math.
- **Vertex-to-fragment bandwidth & cylinder rotation hoisting:**
  - Packed `VOut` from `7` attribute locations to `5` (`camRelPos`, `worldNormalAndFound`, `localNormalAndCos`, `triCoordAndSin`, `albedoRough`).
  - Packed `PrepassVOut` from `6` attribute locations to `4` (`worldNormalAndRough`, `localNormalAndFound`, `triCoord`, `prevClip`).
  - Hoisted `cos(theta)` / `sin(theta)` inside `computeDigVert` so `shadeDigFragment` rotates perturbed local normals via interpolated `(cos, sin)` only when `dot(tangGrad, tangGrad) > 1e-8`, eliminating per-fragment `cylinderRotateNormal()` (`sincSafe` division/trig) and `pertWorldLen2` `inverseSqrt()`. This is an approximation: the rotation uses the renormalised interpolated `(cos, sin)` instead of `cylinderRotateNormal(pertLocalN, interpolated relS)`, and the final world normal is no longer renormalised (it stays unit length to within fp32 rounding).
- **Distance micro-detail pruning (exact by construction):**
  - Gated `digFoundationDetail`'s `1 m` seam groove evaluation behind `if (microFade > 0.0)` and moved terrain `oct1Fade` / `reliefFade` evaluation inside the `foundationMask < 0.999` branch.

### 2. `packages/render/src/ambient/ambient-at.wgsl`
- **Uniform-AO fast return in `upsampleAmbientPacked` and `upsampleAmbientR8`:**
  - Added `aoMax - aoMin <= 5e-4 -> return clamp(s00.x, 0.0, 1.0)` early return skipping `invSigma`, `bilin`, `4x exp2`, and bilateral weights on open/uniform surfaces (checking AO before loading `4x depthTex` in `upsampleAmbientR8`).
  - Replaced `4` `vec2<i32>` coordinate clamps with scalar `x0`/`x1`/`y0`/`y1` bounds clamps and vectorized bilateral weights in `vec4<f32>`.

### 3. `packages/render/src/ambient/gtao.wgsl`
- **Precomputed reversed-Z depth bounds & slice rotation in `csGtao`:**
  - Precomputed `dMin = REVERSED_Z_NEAR_M / (linZ + radiusM)` and `dMax = select(2.0, REVERSED_Z_NEAR_M / (linZ - radiusM), linZ > radiusM)` once per half-res pixel so `sampleGtaoHorizon` rejects background sky (`d <= 0`) and out-of-range depths (`|z - linZ| >= radiusM`) with one branch BEFORE executing `REVERSED_Z_NEAR_M / d` division.
  - Replaced per-slice `cos(phi)`/`sin(phi)` calls inside `csGtao` with incremental `dRot = vec2(cos(dPhi), sin(dPhi))` vector rotation (preserving `continue` safety).
- **Negative Metal 3 Ablation Finding (Reverted):**
  - A prior prototype unrolling all `8` neighbors simultaneously in `csTemporalBilateral` and adding extra `cosH >= 0` / `hit1` / `hit2` branches inside `csGtao` spiked Metal 3 VGPR register pressure and regressed `AmbientPass` (`+28.2%` @ `1080p`, `+44.0%` @ `1440p` — `0.323 -> 0.466 ms`). Reverted `csTemporalBilateral` cleanly back to the compact register-lean loop and kept `origin/main` branch structure inside `sampleGtaoHorizon`.

---

## Hardware Apple Metal 3 Measurements & Parity (`--headless` Chromium)

Paired back-to-back **ABBA** (`origin/main` vs branch, `n = 60` timed frames after `12` warmup frames, `quality: 'high'` `1.0x` native resolution, `64` carved crater/tunnel/foundation chunks, `59` drawn, `0` WebGPU errors):

| Configuration | Pass | `origin/main` `p50` (ms) | Branch `p50` (ms) | Delta `p50` | `origin/main` -> Branch `p95` (ms) |
| --- | --- | --- | --- | --- | --- |
| `1920x1080` standalone | `digging` | `0.391` | **`0.363`** | **`-7.1%`** | `0.650 -> 0.610` (`-6.0%`) |
| `1920x1080` HiFi (no ambient) | `prepass` | `0.133` | **`0.130`** | **`-2.6%`** | `0.393 -> 0.418` (`+6.2%`) |
| `1920x1080` HiFi (no ambient) | `digging` | `0.460` | **`0.425`** | **`-7.7%`** | `0.994 -> 0.795` (`-20.0%`) |
| `1920x1080` HiFi + ambient | `prepass` | `0.134` | **`0.131`** | **`-1.7%`** | `0.245 -> 0.345` (`+40.5%`) |
| `1920x1080` HiFi + ambient | `ambient` | `0.158` | **`0.156`** | **`-0.8%`** | `0.258 -> 0.217` (`-15.7%`) |
| `1920x1080` HiFi + ambient | `digging` | `0.628` | **`0.579`** | **`-7.9%`** | `0.859 -> 0.891` (`+3.7%`) |
| `2560x1440` standalone | `digging` | `0.644` | **`0.607`** | **`-5.6%`** | `1.035 -> 1.000` (`-3.4%`) |
| `2560x1440` HiFi (no ambient) | `prepass` | `0.198` | **`0.196`** | **`-0.7%`** | `0.451 -> 0.468` (`+3.8%`) |
| `2560x1440` HiFi (no ambient) | `digging` | `0.791` | **`0.734`** | **`-7.2%`** | `1.034 -> 1.296` (`+25.3%`) |
| `2560x1440` HiFi + ambient | `prepass` | `0.196` | **`0.196`** | **`-0.3%`** | `0.623 -> 0.500` (`-19.7%`) |
| `2560x1440` HiFi + ambient | `ambient` | `0.314` | **`0.305`** | **`-2.8%`** | `0.477 -> 0.442` (`-7.3%`) |
| `2560x1440` HiFi + ambient | `digging` | `1.087` | **`1.009`** | **`-7.1%`** | `1.958 -> 1.703` (`-13.0%`) |

- **`ambientAt` upsampling delta (`hifi+amb` minus `hifi+noamb` on `digging`):** `0.168 -> 0.154 ms` (**`-8.3%`**) at `1080p`, and `0.296 -> 0.275 ms` (**`-7.1%`**) at `1440p`.
- **Parity (`1280x720`, Metal 3 only; the changes are not bit-exact by construction):**
  - Standalone `DiggingPass`, compared on the tone-mapped 8-bit output: `maxD = 8`, `meanD = 0.0079`, `0.0256%` of pixels differ by more than 1 LSB, `0.0038%` by more than 4 LSB (`0` errors). The `rgba16float` HDR comparison I first reported for this case (`bitDiffs = 0`) was empty: without `render-hifi` there is no `targets.sceneColorTexture`, so the capture hook copied nothing. I withdraw that claim.
  - HiFi + `AmbientPass` (`DiggingPass` and ambient changes together), `rgba16float` HDR: `meanAbs = 1.11e-5`, `885 / 2,764,800` channels (`0.032%`) differ by more than `1e-3`, `maxAbs = 1.66e-2`. Tone-mapped 8-bit: `pctGt1 = 0.0256%`, `pctGt4 = 0.0038%` (`0` errors). Running `origin/main` against itself gives HDR `bitDiffs = 0`, so these differences come from the change, not from run-to-run noise.
  - Parity was measured on Apple Metal 3 only. Other GPUs may round differently.

---

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts`: `3/3` files, `15/15` tests PASS (`3.25s`, `0` WebGPU errors).
- Final post-edit off-GPU checks: `biome check`, `tsc --noEmit`, `node tools/check/src/cli.ts`, `@arcward/render` Node suite, `turbo run typecheck lint --affected`, and `@arcward/web` build (recorded on commit).
