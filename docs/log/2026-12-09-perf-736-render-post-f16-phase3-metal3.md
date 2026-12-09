# Log: `render-post` Phase 3 Metal 3 (`shader-f16` & Specialization) (`2026-12-09`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`, `render-sky` worker)
- **Branch:** `antigravity/perf-736-render-post-f16-phase3-metal3`
- **Issue Refs:** `Refs #736, #2280`
- **Scope (`owns`):** `packages/render/src/post/{bloom.wgsl,bloom.ts,bloom.test.ts,tonemap.wgsl,tonemap.ts,tonemap.test.ts}`, `docs/log/2026-12-09-perf-736-render-post-f16-phase3-metal3.md`

## What Was Profiled & Found (Apple Metal 3, `hasF16: true`, `gpuErrors: []`)

1. **Stage-by-stage Metal 3 breakdown (`ablate-post-r1.mts`, `ablate-post-r2.mts`, `ablate-post-r3.mts`):**
   - `ExposureStage` (`csHistogram` + `csReduce`, `stride = 32`): **`0.0130 ms`** at `1440p`, **`0.0095 ms`** at `1080p` — kept in `f32` to preserve log2 luminance histogram & asymmetric adaptation accuracy.
   - `BloomPyramid` (`maxQuarterLevels = 2`, `quarterMode`): **`0.151 ms`** (`1440p`) / **`0.062 ms`** (`1080p`). Conditional `enable f16;` (`bf16`/`bvec3`) + `BL_USE_SPEC` (`BL_QUARTER_BOX`, `BL_HAS_FIREFLY`) with `MAX_FP16` clamp, `0.25`/`0.125` pre-sum scaling (eliminating `4 * 65504 -> +Inf` saturation), and `f32` `karisWeightScaled` won **`-4.71%`** (`1440p`: `0.1514 -> 0.1443 ms`) and **`-5.23%`** (`1080p`: `0.0623 -> 0.0591 ms`) with **`0` `bitDiffs` / `0` `gt1Lsb` / `0` `nans`** (`maxAbs: 0`).
   - Tested & rejected in `bloom.wgsl`: `workgroup_size(16,8,1)` / `(16,4,1)` / `(32,2,1)` at `1440p` were slightly worse than `(8,8,1)` (`+0.82% / +0.22% / +2.22%` vs `-1.12%`); kept `(8,8,1)`.
   - `PostToneMapStage` (`tonemap.wgsl`): **Empirically rejected `shader-f16`** (`T1_f16_post`, `T2_f16_prepost`, `T4_f16_post_spec`, `T5_f16_prepost_spec`, `T6_full_f16_spec` — even with overflow-safe `acesFitted` `v / max(v, 1.0)` normalization!). Pure `f32` + pipeline specialization (**`T3_spec_f32`**) beat every `f16` variant on speed (`-11.79% .. -19.27%` vs `+5.15%` to `-16.06%`) AND achieved **`0` `byteDiffs` (`maxByte: 0`)** across `rgba8unorm`, `rgba8unorm-srgb`, `long-dusk`, `neutral`, and `120,000` radiance HDR sun regions (whereas `f16` introduced `21,557–744,810` 1-LSB rounding diffs). Non-1:1 dynamic-resolution upscaling (`TM_DIRECT_LOAD = 0`) also cut **`-39.90%`** (`0.0207 -> 0.0124 ms`).

## Changes Implemented

- **`packages/render/src/post/bloom.wgsl` & `packages/render/src/post/bloom.ts`:**
  - Added `bf16`/`bvec3` type aliases (default `f32` in `BLOOM_WGSL`, switched to `enable f16; alias bf16 = f16; alias bvec3 = vec3<f16>;` via `buildBloomWgsl(hasF16)` when `device.features?.has('shader-f16')`).
  - Added `BL_USE_SPEC`, `BL_QUARTER_BOX`, `BL_HAS_FIREFLY` overrides and overflow-safe pre-multiplied `bf16(0.25)`/`bf16(0.125)` box/tent accumulators while retaining `f32` `karisWeightScaled` precision.
  - Added 4-slot pre-allocated non-blocking lazy `createComputePipelineAsync` cache in `BloomPyramid` (`#downFirstSpec`, `#downFirstSpecPending`) with synchronous `createComputePipeline` fallback, `#destroyed` guard, and `destroy()` teardown (`0` steady-state allocations).
- **`packages/render/src/post/tonemap.wgsl` & `packages/render/src/post/tonemap.ts`:**
  - Added `TM_USE_SPEC`, `TM_DIRECT_LOAD`, `TM_HAS_BLOOM`, `TM_HAS_GRAIN`, `TM_HAS_GAMMA`, `TM_HAS_LIFT_GAIN`, `TM_HAS_VIGNETTE`, `TM_CHECK_ART_DIAL` overrides in pure `f32`.
  - Extended `PostToneMapStage.#pipelineFor(format, params)` with a per-format 256-slot non-blocking `createRenderPipelineAsync` specialization cache backed by synchronous unspecialized `base` fallback, `#generation` + `#destroyed` preemption guards, and full `destroy()` cleanup (`0` steady-state allocations).
- **`packages/render/src/post/bloom.test.ts` & `packages/render/src/post/tonemap.test.ts`:**
  - Verified `buildBloomWgsl` conditional `shader-f16` gating (`device.features.has('shader-f16')`), lazy `csDownFirst` specialization + deduplication + `destroy()` safety, and `PostToneMapStage` 256-slot specialization keys across `bgra8unorm` / `rgba8unorm-srgb`, deduplication, and `destroy()` isolation.

## Measurements (Apple Metal 3, `hasF16: true`, `gpuErrors: []`)

| Pass / Scene | R2 Measured Speedup (`ablate-post-r2.mts`) | Final Parity (`verify-post-final.mts` vs `origin/main`) |
| --- | --- | --- |
| `BloomPyramid` `day_sun120k_1440p` | `0.1514 -> 0.1443 ms` (**`-4.71%`**) | `bitDiffs: 0`, `gt1Lsb: 0`, `maxAbs: 0`, `nans: 0` |
| `BloomPyramid` `day_sun120k_1080p` | `0.0623 -> 0.0591 ms` (**`-5.23%`**) | `bitDiffs: 0`, `gt1Lsb: 0`, `maxAbs: 0`, `nans: 0` |
| `PostToneMapStage` `day_sun120k_1440p` | `0.0525 -> 0.0424 ms` (**`-19.27%`**) | `byteDiffs: 0`, `gt1Byte: 0`, `maxByte: 0` (`pairedPct -3.81%`) |
| `PostToneMapStage` `day_srgb_1440p` | `0.0513 -> 0.0428 ms` (**`-16.58%`**) | `byteDiffs: 0`, `gt1Byte: 0`, `maxByte: 0` (`pairedPct -3.11%`) |
| `PostToneMapStage` `dusk_grade_1440p` | `0.0598 -> 0.0524 ms` (**`-12.35%`**) | `byteDiffs: 0`, `gt1Byte: 0`, `maxByte: 0` (`pairedPct -1.12%`) |
| `PostToneMapStage` `night_nobloom_1440p` | `0.0396 -> 0.0349 ms` (**`-11.79%`**) | `byteDiffs: 0`, `gt1Byte: 0`, `maxByte: 0` |
| `PostToneMapStage` `day_sun120k_1080p` | `0.0303 -> 0.0248 ms` (**`-18.15%`**) | `byteDiffs: 0`, `gt1Byte: 0`, `maxByte: 0` |

## Verification Checks

- `pnpm exec biome check packages/render/src/post/ docs/log/2026-12-09-perf-736-render-post-f16-phase3-metal3.md`
- `pnpm --filter @arcward/render exec vitest run --project node src/post/` (`4/4` files, `49/49` tests PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/` (`1/1` file, `6/6` tests PASS)
- `pnpm --filter @arcward/render run typecheck` PASS
- `node --experimental-strip-types tools/check/src/cli.ts` PASS
- `pnpm --filter @arcward/web run build` PASS
