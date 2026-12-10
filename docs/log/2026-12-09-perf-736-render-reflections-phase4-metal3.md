# `ReflectionsPass` Metal 3 Phase 4 Optimization (`Refs #736, #2280`)

- **Tool / Model:** `[antigravity auto]` (`render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-reflections-phase4-metal3`
- **Base:** `origin/main` @ `bd7843b1` (builds directly on Phase 1 `#2226`, Phase 2 `#2342`, and Phase 3 `#2548`)
- **Owned Scope:**
  - `packages/render/src/reflections/ssr.wgsl`
  - `packages/render/src/reflections/ssr.ts`
  - `packages/render/src/reflections/probe.wgsl`
  - `packages/render/src/reflections/ssr.test.ts`
  - `packages/render/src/reflections/probe.test.ts`
  - `docs/log/2026-12-09-perf-736-render-reflections-phase4-metal3.md`
  (`0` edits to `index.ts`, `public.ts`, unrelated passes, `packages/core`, lockfile, or workflows.)

---

## Summary of Verified Changes

1. **Exact-Order 4-Wide Parallel `depthTex` Prefetch + Shared `refineSsrHit` (`packages/render/src/reflections/ssr.wgsl`):**
   - Factored the reversed-Z thickness check, screen-space binary search, and edge/distance confidence calculation into `fn refineSsrHit(...)` so the non-Hi-Z and Hi-Z march loops stay compact with lower live-register pressure (unexpected bonus: also cut full-res `nontemp_hiz_1440p` by **`-14.99% p10` / `-13.07% paired`**!).
   - On the `!useHiZ` temporal/wet SSR path (`csWaterSsrChecker`, `csWaterSsrQuarter`, `csWetOpaqueSsr`), replaced the serialized 1-load-per-iteration `depthTex` loop with an exact-order 4-wide parallel prefetch (`sB = sA + sStep; sC = sB + sStep; sD = sC + sStep; sCur = sD + sStep;`), issuing 4 `depthTex` loads concurrently while checking `hA -> hB -> hC -> hD` in exact scalar order (**`0` `bitDiffs`**, **`0` `gt1e3`**).
2. **Selective `SSR_SPEC_HIZ` & `SSR_SPEC_WATER_DEPTH` Specialization for Quarter/Checker + Zero-Alloc Pipeline Lookup (`packages/render/src/reflections/ssr.wgsl`, `ssr.ts`):**
   - Added `override SSR_SPEC_HIZ: bool = false;` and `override SSR_SPEC_WATER_DEPTH: bool = false;` so `csWaterSsrQuarter` and `csWaterSsrChecker` specialize out the dead Hi-Z loop and Citardauq `intersectWaterDist()` cylinder fallback via non-blocking `createComputePipelineAsync` **without** locking `SSR_TEMPORAL` (avoiding the Metal LLVM binary-search loop-unrolling regression seen in Phase 3 `#2548`).
   - Checked `this.#ssrSpecPipes.get(specKey)` and `this.#ssrSpecPending.has(specKey)` **before** allocating the `constants` object in `#getWaterPipe` and `#getWetOpaquePipe`, eliminating per-frame heap object allocations inside `encodeIntoPass()`.
3. **Barrier-Free `csWetOpaqueSsr` `wetFlag` Write (`packages/render/src/reflections/ssr.wgsl`):**
   - Removed `var<workgroup> wgWetFound: atomic<u32>;` and both `workgroupBarrier()`s from `csWetOpaqueSsr`, replacing the workgroup reduction with `if (threadWet && atomicLoad(&wetFlag) == 0u) { atomicStore(&wetFlag, 1u); }` so fast dry/probe-only SIMD waves retire without stalling on worst-case 10-step raymarch waves (`0` `bitDiffs`).
4. **`csClassifyTiles` Laptop `allWater` Unlock & Shared `indirect[4]` Dispatch (`packages/render/src/reflections/ssr.ts`):**
   - Removed the overly broad `|| outW != sceneW || outH != sceneH` from `hasDry = true` in `SSR_CLASSIFY_WGSL` (the 2x2 fallback loop already inspects the exact same `scenePx` coordinates as `csResolveQuarter` and sets `hasDry = true` on any dry pixel), unlocking the zero-`waterSurface`-read `allWater` fast path on `low` quality (`-10.76%` to `-15.08%` compute pass time on `1080p`/`1440p low`, `0` `bitDiffs`).
   - Removed the duplicate `atomicAdd(&indirect[8], wStep)` in `csClassifyTiles` and pointed `resolvePipe` / `resolveQuarterPipe` at `indirect[4]` (byte offset `16`), halving global water-tile `atomicAdd` contention (`0` `bitDiffs`).
5. **`probe.wgsl` Algebraic Corona Squaring (`0` `pow()`) & Hemisphere Early-Outs (`packages/render/src/reflections/probe.wgsl`):**
   - Replaced `pow(max(mu, 1e-6), 180.0)` with exact algebraic squaring (`mu32`, `mu64`, `mu128`, `mu128 * mu32 * mu16 * mu4`), eliminating the last `pow()` call in `packages/render/src/reflections/`.
   - Guarded `skyCol` (`skyNearAtmosphere`/`hifiSampleSkyView` + `evalBeyondSky`) behind `if (upMix > 0.0)` and `groundCol` (`horizonInScatter`) behind `if (upMix < 1.0)` so each hemisphere skips the dead half (`-3.64%` to `-4.18%` paired on `ReflectionProbe` bake+filter).

---

## Rejected Hypotheses (Empirical Real Apple Metal 3 ABBA, R1–R3)

All rejected candidates were measured on native Apple Metal 3 (`hasF16: true`, `hasTs: true`, `gpuErrors: []`):
- **Dedicated `csResolveChecker` + `skipQy` zero-store elimination (`checker_skip`, `checker_skip_simd`, `checker_ded`):**
  - Regressed `+1.11%` on `coastal_wet_1440p` (`CMP 0.5050 -> 0.5184 ms`) and `+1.50% CMP` on `lake_high_1440p` due to 50/50 checkerboard branch divergence inside SIMD-32 waves (`lidx` remapping further regressed `+4.07%..+4.35%` from breaking 2D `dstTex` store coalescing); rejected.
- **`traceSsr` multiplicative step offsets (`sCur + sStep * 2.0/3.0/4.0`) & pixel-space marching (`trace_pxmarch`, `trace_px_pf4`):**
  - Introduced `23..89` `gt1e3` pixels (`maxAbs = 0.031..4.967`) on sharp silhouette/beacon edges from 1-ULP rounding shifts vs scalar `sCur += sStep`; replaced with exact-order `sB = sA + sStep; sC = sB + sStep; sD = sC + sStep;` (**`0` `bitDiffs`**).
- **`csClassifyTiles` `@workgroup_size(8, 4, 1)` ILP + tree reduction (`classify_8x4_ilp`), `classify_store3`, and runtime specialization (`classify_spec`):**
  - `8x4` regressed `CLS` slightly (`+0.7%..+3.4%`) and `classify_spec` regressed `lake_low_1080p` `CLS` (`+6.0%`); kept `(8, 8, 1)` with `allWater` unlock + single `indirect[4]` atomic.
- **Hoisting `motionTex` fetch above `curTex` in `csResolveQuarter` (`resolve_hoist_motion`):**
  - Regressed `+0.37%..+1.60%` p10 from extra live registers on dry/no-temporal paths; rejected.
- **`OPAQUE_COMPOSITE_WGSL` `f16` return (`comp_f16`) & sharing `baseWeight` into `traceSsr` (`wet_share_bw`):**
  - Within noise or regressed (`wet_share_bw` `+4.78% p10` on `coastal_wet_1440p`); rejected.
- **`enable f16;` in `probe.wgsl`:**
  - Kept pure `f32` in `probe.wgsl` (clean, near bit-exact parity across all mips).

---

## Final Real Apple Metal 3 Verification (Live `HEAD` vs `origin/main` `bd7843b1`)

Measured via `verify-reflections-p4-final.mjs` (true untouched `origin/main` vs live `HEAD` on one Apple Metal 3 `GPUDevice`, cool-paced `80 ms` between scenes, 6-frame in-encoder clock-spin preamble, 6 symmetric `A-B-B-A`/`B-A-A-B` rounds × 6 frames/block = 72 samples/side, `gpuErrors: []`):

### 1. Native `shader-f16` Enabled (`hasF16 = true`, `hasTs = true`, `gpuErrors = []`)

| Scenario | `origin/main` p10 | `HEAD` p10 | p10 Delta | Paired Med Delta | Compute Pass p10 (Paired) | `rgba16float` Parity (`<= 1e-3` / `gt1e3` / `maxAbs` / `nans`) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `coastal_wet_1440p` | `0.6612 ms` | `0.6494 ms` | **`-1.79%`** | **`-11.67%`** | `0.4780 -> 0.4652 ms` (`-4.50%`) | refl **`100.00000%`** (`0` / `0.000488` / `0`); wet **`0` bitDiffs** (`0` / `0` / `0`) |
| `lake_high_1440p` | `0.4708 ms` | `0.4607 ms` | **`-2.15%`** | **`-2.53%`** | `0.4073 -> 0.3957 ms` (`-3.27%`) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `lake_low_1440p` | `0.3121 ms` | `0.2812 ms` | **`-9.91%`** | **`-9.56%`** | `0.2344 -> 0.1982 ms` (**`-14.43%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `lake_low_1080p` | `0.1608 ms` | `0.1504 ms` | **`-6.50%`** | **`-6.40%`** | `0.1192 -> 0.1067 ms` (**`-10.76%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `nontemp_hiz_1440p` | `1.2953 ms` | `1.1011 ms` | **`-14.99%`** | **`-13.07%`** | `1.2201 -> 1.0358 ms` (**`-15.34%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `ReflectionProbe` (`256^2` 5-mip) | `0.0309 ms` | `0.0297 ms` | **`-3.78%`** | **`-3.64%`** | bake + 4-mip prefilter | mip0 **`99.99542%`** (`3/65536`, `0.001953`, `0` NaN); mip4 **`100.00000%`** (`0` / `0.000488` / `0`) |

### 2. Forced Pure-`f32` Fallback (`hasF16 = false`, `hasTs = true`, `gpuErrors = []`)

| Scenario | `origin/main` p10 | `HEAD` p10 | p10 Delta | Paired Med Delta | Compute Pass p10 (Paired) | `rgba16float` Parity (`<= 1e-3` / `gt1e3` / `maxAbs` / `nans`) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `coastal_wet_1440p` | `0.6750 ms` | `0.6650 ms` | **`-1.47%`** | **`-2.95%`** | `0.4833 -> 0.4712 ms` (`-3.06%`) | refl **`100.00000%`** (`0` / `0.000488` / `0`); wet **`0` bitDiffs** (`0` / `0` / `0`) |
| `lake_high_1440p` | `0.4777 ms` | `0.4657 ms` | **`-2.51%`** | **`-6.95%`** | `0.4119 -> 0.3977 ms` (**`-6.94%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `lake_low_1440p` | `0.3332 ms` | `0.3008 ms` | **`-9.70%`** | **`-9.94%`** | `0.2489 -> 0.2118 ms` (**`-15.08%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `lake_low_1080p` | `0.1652 ms` | `0.1575 ms` | **`-4.71%`** | **`-5.18%`** | `0.1227 -> 0.1117 ms` (**`-8.92%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `nontemp_hiz_1440p` | `1.3181 ms` | `1.1248 ms` | **`-14.67%`** | **`-14.21%`** | `1.2361 -> 1.0501 ms` (**`-14.51%`**) | **`100.00000%`** (`0` / `0.000488` / `0`) |
| `ReflectionProbe` (`256^2` 5-mip) | `0.0181 ms` | `0.0178 ms` | **`-1.84%`** | **`-4.18%`** | bake + 4-mip prefilter | mip0 **`99.99542%`** (`3/65536`, `0.001953`, `0` NaN); mip4 **`100.00000%`** (`0` / `0.000488` / `0`) |

---

## Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: **PASS** (`2/2` files, `5/5` tests on real Apple Metal 3).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: **PASS** (`3/3` files, `27/27` tests).
- `pnpm exec biome check packages/render/src/reflections/`: **PASS** (`8` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (all checks green).
- `pnpm --filter @arcward/web run build`: **PASS**.
