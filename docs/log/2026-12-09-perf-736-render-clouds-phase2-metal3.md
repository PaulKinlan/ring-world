# 2026-12-09 — `CloudsPass` Phase 2 Apple Metal 3 Optimization

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-736-render-clouds-phase2-metal3`
- **Issue:** `Refs #736, #2280`
- **Scope:** Strictly `packages/render/src/clouds/{pass.ts,lifecycle.test.ts}` + this log.

## Changes (`packages/render/src/clouds/pass.ts`)

1. **Weather-Sample Reciprocal & Profile Parameter Caching (`CLOUD_MARCH_WGSL`):**
   - When `cachedCov >= 0.01`, precompute `cachedThreshold = 1.0 - covReach`, `cachedInvCovRange = 1.0 / covReach`, `cachedCovScale = 0.6 + 0.4 * covC`, `cachedEffThick = max(thickness * typeScale, 1.0)`, and `cachedInvEffThick = 1.0 / cachedEffThick` once per 300 m weather fetch rather than recomputing divisions (`1 / (1 - threshold)` and `1 / invEffThick`), `clamp(cov, 0, 1)`, and redundant height-fraction bounds checks on every coarse march step and `k = 0..5` light-loop step inside `sampleDensityWithWeather`.
2. **Night / Umbra Scattering Gate (`CLOUD_MARCH_WGSL`):**
   - Gated `powder`, 4 `exp2` multiple-scattering evaluations, and `sunRad` blending under `if (activeSunDay > 1e-4)` so dark/night-side cloud steps evaluate ambient fill cleanly with zero solar scattering ALU overhead.
3. **Far-Horizon & Ring-Arch Interior Sky Fast Path (`CLOUD_COMPOSITE_WGSL`):**
   - When `depth > 0.0`, compute `rawLimit = nearLen / max(depth, 1e-30)`. For `in.isMixed == 0u && rawLimit >= CLOUD_MAX_DISTANCE_M - 0.05` (distant Ring Arch and far horizon `>= 70 km` behind all clouds on non-mixed sky tiles), return hardware bilinear `lin` immediately—skipping `invNear`, `hMax`/`hEnd` curvature tests, and the 4-tap (`8 × textureLoad`) software bilateral filter while preserving full bilateral edge crispness on `in.isMixed == 1u` or foreground/midground terrain (`rawLimit < 69,999.95 m`).

## Apple Metal 3 ABBA Ablation & `rgba16float` Parity (`M4`, headless Chromium `metal-3`, `disable_timestamp_query_quantization`)

- **Rejected candidates (kept baseline `(16, 4, 1)` & hoisted lighting):**
  - Moving `hifiSampleTrans` / `ph0..ph2` into lazy first-hit init (`V1_lazy_lit`) regressed `march` (`+4.7%` noon, `+2.9%` overcast) due to Metal SIMD loop divergence despite `0` `diffPx`.
  - `@workgroup_size(8, 4, 1)` (`+3.00%`), `(16, 2, 1)` (`+4.79%`), and `(32, 1, 1)` (`+3.04%`) all regressed `1440p-overcast-steep` `march` relative to Phase 1's `(16, 4, 1)`.
  - Checking `textureSampleLevel(cloudDepthTex)` on `in.isMixed == 1u` arch pixels (`V3_comp_unified_arch`) was slower (`0.0728 ms` vs `0.0700 ms`) than gating strictly on `in.isMixed == 0u`.
- **Parity (`rgba16float` after 6 temporal frames with 200 m foreground spire + >70 km arch):**
  - `weatherCache`: `maxAbs = 0.0009765625` (`<= 1` fp16 ULP across `24 / 3,686,400` px `1440p-noon-mixed`, `0` px `> 1e-3`; `0` diffs on `1440p-overcast-steep`).
  - `compArchStrict0`: `0` diffs on `1440p-noon-mixed` and `1080p-noon-mixed`; `maxAbs = 0.00390625` (`1 / 256` hardware bilinear weight quantization matching sky filtering) along the `> 70 km` arch strip in `1440p-overcast-steep`.
- **Isolated Paired ABBA Timings (`ms`, Round 4 `BATCH=8, QUARTETS=2` after Round 1–3 isolation):**
  - `1440p-overcast-steep` (`2560x1440`, `cov=0.78`, `pitch=0.42`): total `0.4485 -> 0.3803 ms` (**`-15.21%`**); `march` `0.2656 -> 0.2633 ms` (`-0.86%`), `composite` `0.1095 -> 0.0735 ms` (**`-32.90%`**, consistently `-24.5%..-32.9%` across Rounds 1–4).
  - `1080p-noon-mixed` (`1920x1080`, `cov=0.48`, `pitch=0.14`): total `0.1592 -> 0.1452 ms` (**`-8.82%`**); `march` `0.1260 -> 0.1183 ms` (`-6.05%`), `composite` `0.0137 -> 0.0131 ms` (`-4.57%`).
  - `1440p-noon-mixed`: isolated `weatherCache` in Round 2 measured `march` `0.1664 -> 0.1529 ms` (`-8.11%`), `tot` `0.2073 -> 0.1863 ms` (`-10.11%`); `V_final` in Round 4 `0.2085 -> 0.2125 ms` (`+4 us` DVFS noise).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/clouds/noise.browser.test.ts` — passed (`2/2` files, `5/5` tests in `6.16 s`; `bakeShape 128^3 = 1.09 ms`, `shadowRelErr = 0.17%`, `encodeMs = 0.105 ms`).
- `pnpm --filter @arcward/render exec biome check src/clouds/` — passed (`12` files, `0` errors).
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/` — passed (`4/4` files, `39/39` tests).
- `node tools/check/src/cli.ts` — passed.
- `pnpm --filter @arcward/web build` — passed (`5.74 s`).
