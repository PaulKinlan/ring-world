# ReflectionsPass Metal 3 Phase 3 Optimization (`shader-f16`, Pipeline Overrides, `textureGather` Hi-Z)

- **Branch:** `antigravity/perf-736-render-reflections-f16-phase3-metal3`
- **Issue:** `#736`
- **Tool / Model:** `worldgen-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Scope:** `packages/render/src/reflections/*` + `docs/log/2026-12-09-perf-736-render-reflections-f16-phase3-metal3.md`

## Summary of Changes

1. **Conditional `shader-f16` in `ssr.wgsl` via `buildSsrWgsl(useShaderF16)` (`packages/render/src/reflections/ssr.ts`):**
   - `SsrEngine` checks `device.features?.has('shader-f16')` and compiles the `enable f16;` SSR shader variant only on hardware supporting `shader-f16` (with `SSR_WGSL` remaining pure `f32` for fallback devices and static inspection tests).
   - Half-precision (`vec3<f16>` / `f16`) is scoped strictly to HDR probe sampling (`sampleProbe`), scene color blends (`outCol`, `reflCol`, `hitCol`), and wet-opaque scaled output (`col`), while ray projection, Hi-Z stepping, reversed-Z binary search, Fresnel, fade factors, and confidence weights stay in `f32` to preserve `0` `gt1e3` parity.
   - Removed the redundant `normalize(dir)` in `sampleProbe` (both callers already normalize `reflDir`).

2. **Non-Blocking Dynamic `SSR_USE_SPEC` Pipeline Overrides (`packages/render/src/reflections/ssr.wgsl`, `ssr.ts`):**
   - Added `SSR_USE_SPEC`, `SSR_HIZ_ENABLED`, `SSR_TEMPORAL`, `SSR_PROBE_ONLY`, and `SSR_USE_WATER_DEPTH` overridable constants alongside `SSR_SAME_RES`.
   - When `SSR_USE_SPEC = true` on full-res `csWaterSsr` and `csWetOpaqueSsr`, Dawn/Metal specializes dead branches (Hi-Z traversal vs skipped Hi-Z, `waterDepthTex` vs analytical plane/cylinder intersection, temporal step counts, and `probeOnly` early-outs) without stalling frame 1: prebuilt `SSR_USE_SPEC = false` baseline pipelines render immediately while `createComputePipelineAsync` populates `#ssrSpecPipes` (guarded by `#destroyed`, cleared on `destroy()`, and kept synchronous when `createComputePipelineAsync` is absent in unit mocks).
   - Replaced the stale `#opaqueNoHizPipe = #opaquePipe` field with `#getWetOpaquePipe()` keyed by `(hizEnabled, probeOnly)`.
   - Kept `csWaterSsrQuarter` and `csWaterSsrChecker` unspecialized (`SSR_USE_SPEC = false`) after Metal 3 batched ABBA proved unrolling specialized paths slightly raised register/occupancy pressure (`+4 µs` at `0.103 ms`), whereas full-res `csWaterSsr` and `csWetOpaqueSsr` gained `-29%` to `-40%`.

3. **Branchless `4 × textureGather` Hi-Z Quarter-Res Init (`packages/render/src/reflections/hiz.wgsl`, `ssr.ts`):**
   - Replaced the 16-tap `textureLoad` + bounds-branch loop in `csHiZQuarter` with 4 `textureGather(depthSrc, depthSampler, ...)` taps bound to `#nearestSampler` (`clamp-to-edge`, `binding 3`).

## What Was Tested & Rejected (Metal 3 ABBA)

- **`enable f16;` in `SSR_RESOLVE_WGSL`:** Regressed `+0.10%..+6.74%` (`1080p_low_quarter` `+6.74% p50`) from `f32<->f16` conversion overhead on bandwidth-bound resolve; rejected.
- **`f16` on fade/confidence math (`calcRoughFade`, `calcEdgeFade`, `facingFade`, `conf`):** Caused `252..2,176` pixels `gt1e3` (`maxAbs = 0.00195`); rejected.
- **`@workgroup_size(16, 4)`:** Regressed `+1.46%` on `1080p_low_quarter` and `+0.35%` on `1440p_nontemp_hiz`; kept `(8, 8, 1)`.
- **Forcing Hi-Z on temporal water paths:** Changed output (`121,724` pixels `gt1e3`); rejected.

## Real Apple Metal 3 & Parity Measurements (`origin/main` vs `HEAD`)

Measured with `final-verify-refl.mts` (real `ReflectionsPass`, zero proxies, `N_BATCH = 8` clock-locked GPU submits × 6 ABBA rounds = 48 samples/side, `hasF16 = true`, `gpuErrors = []`):

| Scenario | `origin/main` p10 (ms) | `HEAD` p10 (ms) | p10 Delta | `origin/main` p50 (ms) | `HEAD` p50 (ms) | p50 Delta | `rgba16float` Parity (`gt1e3` / `maxAbs`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `1440p_nontemp_hiz` | `2.1756` | `1.4456` | **`-33.55%`** | `2.4573` | `1.7370` | **`-29.31%`** | `0` / `0.000977` (wet `0`) |
| `1080p_nontemp_hiz` | `1.1184` | `0.8095` | **`-27.61%`** | `1.3141` | `1.0103` | **`-23.12%`** | `0` / `0.000977` (wet `0`) |
| `1440p_checker_wet` | `0.4795` | `0.4746` | **`-1.01%`** | `0.4905` | `0.4900` | `-0.10%` | `0` / `0.000977` (wet `0`) |
| `1080p_low_quarter` | `0.1046` | `0.1053` | `+0.64%` (`+0.7 µs`) | `0.1067` | `0.1080` | `+1.13%` | `0` / `0.000977` (`-`) |

SwiftShader `f32` fallback verification (`final-verify-refl.mts --swift`, `640×360` across `checker_wet`, `low_quarter`, `nontemp_hiz`): `0` `gt1e3`, `maxAbs = 0.000977`, `wetGt1e3 = 0`, `gpuErrors = []`.

## Checks Run

- `pnpm --filter @arcward/render exec biome check src/reflections/`: PASS (`8` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: `3/3` files, `27/27` tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts`: `1/1` file, `4/4` tests PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
