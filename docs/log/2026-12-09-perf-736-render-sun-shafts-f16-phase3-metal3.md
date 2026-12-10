# 2026-12-09 — SunShaftsPass Metal 3 Phase-3 Optimization (`Refs #736, #2280`)

- **Agent / Model:** Antigravity (`render-taa`, `auto` / `Gemini Pro Next`)
- **Branch:** `antigravity/perf-736-render-sun-shafts-f16-phase3-metal3`
- **Owned files modified:**
  - `packages/render/src/sun-shafts/sun-shafts.wgsl`
  - `packages/render/src/sun-shafts/model.ts`
  - `packages/render/src/sun-shafts/pass.ts`
  - `packages/render/src/sun-shafts/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-sun-shafts-f16-phase3-metal3.md`

## 1. Root-Cause X-Ray on Apple Metal 3

Measured on Apple Silicon Chromium WebGPU (`--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`, `shader-f16 = true`, 1-pass-per-submit timestamp queries, interleaved `ABBA` with `selfCheck` noise guard):

- **Baseline `origin/main` `SunShaftsPass` (`12`-sample radial `textureLoad(depthTex, px, 0)` loop):**
  - `1440_dawn_center` (`2560x1440`, sun on-screen): `0.4483 ms` (`x_noLoop = 0.0380 ms` -> **`91.2%` of GPU time is inside the 12-tap radial occlusion loop**).
  - `1440_dusk_edge` (`2560x1440`, sun off-screen `yaw = -0.92`): `0.4387 ms` (`x_noLoop = 0.0498 ms` -> **`85.3%` inside the radial loop**).
  - `1080_dawn_center` (`1920x1080`, sun on-screen): `0.2459 ms` (`x_noLoop = 0.0242 ms` -> **`90.0%` inside the radial loop**).
- The original `for (var i = 0u; i < 12u; i++)` evaluated `if (inBounds)` on every iteration (blocking Apple Metal 3 from overlapping radial `textureLoad` latency), re-converted `sUv * depthDimsF` each iteration, accumulated `weightSum` per pixel in the loop, and divided by `max(weightSum, 1e-4)` per fragment.
- On the CPU side, `packSunShaftsInto()` allocated a fresh `{ active, reason, strength, sunUvX, sunUvY }` object on every `encode()` call.

## 2. Kept Optimizations

1. **Unified `2x6` `textureLoad` bursts + exact monotonic ray-box `nValid` early-exit (`sun-shafts.wgsl`):**
   - Precomputes pixel-space step `dp = stepUv * depthDimsF` and `p0f = inPx + dp * jitter`, closed-form geometric `invWeightSum` and `w1..w6` powers from uniform `decay`, and issues `textureLoad(depthTex, clamp(vec2<i32>(...), 0, depthMaxI), 0)` in two 6-tap bursts to overlap L1/L2 latency.
   - For off-screen suns (`!SS_SUN_IN_BOUNDS`), computes the exact monotonic ray-box exit tap count `nValid ∈ [0, 12]` (guarded against `|stepUv| <= 1e-7` zero-div and `tMax` overflow), early-returning on `tMax < 0.0` (0 loads) and running `6`-tap bursts + minimal tail loop (`0..5` taps) with zero per-tap `inBounds` branches.
   - Moves cheap `viewportFade` early-out ahead of ray normalization, computes `cosTheta` via `dot(in.ray, ss.sunDir.xyz) * inverseSqrt(...)`, and replaces `sqrt` + division in `stepUv` with `min(1.0, 0.95 * inverseSqrt(...))`.
2. **Parallel `override SS_SUN_IN_BOUNDS: bool` pipeline specialization (`pass.ts`, `model.ts`, `sun-shafts.wgsl`):**
   - `init()` compiles both `SS_SUN_IN_BOUNDS: 0` (general/off-screen) and `SS_SUN_IN_BOUNDS: 1` (on-screen sun in `[0, 1]^2`, where `densityScale = 0.88 < 1.0` guarantees all 12 taps stay inside `[0, 1]^2` so the `nValid`/tail path dead-code-eliminates) in parallel via `Promise.all`, sharing one `GPUShaderModule` and `GPUPipelineLayout` (zero mid-flight stalls, full `#initToken`/`#destroyed` cancellation safety).
   - Ablation R2 (`r2e` vs `r2g`) proved `SS_SUN_IN_BOUNDS` specialization delivers **`+7.2%` to `+10.8%` extra speedup** over the unspecialized `nValid` path.
3. **Conditional `shader-f16` with pure-`f32` fallback (`pass.ts`, `sun-shafts.wgsl`):**
   - `buildSunShaftsShaderWgsl(useF16)` gates `enable f16;` and `sf16`/`svec2`/`svec3` aliases on `device.features?.has('shader-f16')`, keeping `SUN_SHAFTS_SHADER_WGSL` pure `f32` by default.
   - Keeps UV, ray, `ssIgn`, `depthDimsF`, pixel coordinates, and Henyey-Greenstein `mie` (`1.5184 - 1.44 * cosTheta`) in `f32` (preventing `f16` cancellation near the sun disk), narrowing only uniform-derived weights (`w1..w6`, `invWeightSum`), radial accumulation (`accum`, `occ`), `fgScale`, `baseGain`, `scalar`, and final `col` to `sf16`/`svec3`.
4. **True zero-allocation `packSunShaftsInto` (`model.ts`):**
   - Reuses a pre-allocated mutable `scratch.result` inside `SunShaftsScratch` (carrying `sunInBounds`) across all active and fast-skip paths.

## 3. Rejected Ablations (Measured on Metal 3)

- **`f16` Henyey-Greenstein `mie` (R1 `v2`):** Caused catastrophic cancellation near the sun disk (`1.5184 - 1.44 * cosTheta` -> `gt1e3 = 109,127`, `maxAbs = 0.0211`); keeping `mie` in `f32` dropped `gt1e3` from `109,127` to **`9` / `14.7M` (`99.99994%`)**.
- **`discard;` on early-out returns (R1 `v5`):** Caused a **`+54.13%` regression** on `1440_dusk_edge` (`0.3569 -> 0.5506 ms`) due to Metal 3 TBDR helper/scheduling disruption.
- **`if (allInBounds) { 12 taps } else { 12-tap loop }` without `nValid` (R1 `v1..v4`):** Regressed `1440_dusk_edge` by `+2.34% .. +3.03%`; replaced by exact ray-box `nValid` + unified `2x6` + tail, flipping `1440_dusk_edge` to **`-12.68%`**.
- **Hardware `textureSampleCompareLevel` (`compare: 'greater-equal'`, `nearest`) (R3 `r3d/r3e/r3f`):** Head-to-head ABBA showed `+13.88%` to **`+53.06%` slower** than direct `textureLoad` on Apple Metal 3 (`0.2077 -> 0.3178 ms` at `1080p`, `0.3221 -> 0.4406 ms` at `1440p`).
- **Early `centerDepth` load overlapped with burst 0 (R3 `r3c`):** Regressed heaviest scene `1440_dawn_center` by `+1.3%` due to live-register pressure across all 12 taps; keeping `centerDepth` after `occ <= 0.002` also skips the 13th texture load on solid occluders.

## 4. Final Metal 3 ABBA + Parity Measurements (`origin/main` vs Working Tree)

Measured with `ablate-sun-shafts-final.mjs` (`20` interleaved ABBA pairs per variant, `16` pairs `selfCheck`, `gpuErrors = []`, `nans = 0`):

| Scene | `selfCheck` | `opt_f16` (`shader-f16`) | `opt_f32` (pure-`f32` fallback) | `opt_f16` Parity (`<= 1e-3`, `gt1e3`, `nans`) | `opt_f32` Parity (`<= 1e-3`, `gt1e3`, `nans`) |
| --- | ---: | ---: | ---: | --- | --- |
| `1440_dawn_center` (`2560x1440`, `sunInBounds=true`) | `+0.79%` | `0.4378 -> 0.3187 ms` (**`-27.27%`**, `-0.1194 ms`) | `0.4384 -> 0.3207 ms` (**`-27.10%`**, `-0.1188 ms`) | `99.99994%` (`9` / `14.7M`, `0` NaN) | `99.99995%` (`8` / `14.7M`, `0` NaN) |
| `1440_dusk_edge` (`2560x1440`, `sunInBounds=false`) | `+0.08%` | `0.3558 -> 0.3118 ms` (**`-12.68%`**, `-0.0451 ms`) | `0.3528 -> 0.3094 ms` (**`-12.19%`**, `-0.0430 ms`) | `99.99989%` (`16` / `14.7M`, `0` NaN) | `99.99989%` (`16` / `14.7M`, `0` NaN) |
| `1440_solid_wall` (`2560x1440`, `sunInBounds=true`) | `+0.12%` | `0.4249 -> 0.3123 ms` (**`-26.71%`**, `-0.1135 ms`) | `0.4248 -> 0.3121 ms` (**`-26.72%`**, `-0.1135 ms`) | `100.00000%` (`0` bitDiffs, `0` NaN) | `100.00000%` (`0` bitDiffs, `0` NaN) |
| `1080_dawn_center` (`1920x1080`, `sunInBounds=true`) | `+0.20%` | `0.2463 -> 0.1588 ms` (**`-35.73%`**, `-0.0880 ms`) | `0.2480 -> 0.1600 ms` (**`-35.24%`**, `-0.0874 ms`) | `99.99992%` (`7` / `8.29M`, `0` NaN) | `99.99993%` (`6` / `8.29M`, `0` NaN) |

*(The `6..16` channels `> 1e-3` out of `8.29M..14.7M` occur on single sub-pixel ridge silhouette boundaries where `p0f + dp * k` vs `(in.uv + stepUv * (k + jitter)) * depthDimsF` rounds across an integer texel boundary.)*

## 5. Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sun-shafts/pass.browser.test.ts`: **1/1 PASS** (`373 ms`, `1080p warm frame CPU 0.058 ms`, `ridgeRGB=982047/691650/353166`, solid wall `0`, behind-camera `0`, `reducedMotion` `0`-byte diff).
- `pnpm --filter @arcward/render exec vitest run --project node src/sun-shafts/`: **4/4 PASS** (incl. conditional `shader-f16` / pure-`f32` fallback, zero-alloc `scratch.result`, and `SS_SUN_IN_BOUNDS` pipeline selection).
- `pnpm exec biome check packages/render/src/sun-shafts docs/log/2026-12-09-perf-736-render-sun-shafts-f16-phase3-metal3.md`: PASS.
- `pnpm --filter @arcward/render typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
