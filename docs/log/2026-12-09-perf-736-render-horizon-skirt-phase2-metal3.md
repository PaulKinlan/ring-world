# Session Log: OverviewSkirtPass Apple Metal 3 Phase 2 (`#736`, `#2280`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-736-render-horizon-skirt-phase2-metal3`
- **Issue Refs:** `Refs #736, #2280`
- **Owns / Scope:**
  - `packages/render/src/horizon-skirt/geometry.ts`
  - `packages/render/src/horizon-skirt/skirt.wgsl`
  - `packages/render/src/horizon-skirt/pass.ts`
  - `packages/render/src/horizon-skirt/geometry.test.ts`
  - `packages/render/src/horizon-skirt/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-horizon-skirt-phase2-metal3.md`

## Summary of Changes

1. **Lazy Async Pipeline Specialization (`packages/render/src/horizon-skirt/pass.ts`, `skirt.wgsl`)**
   - Added WGSL pipeline overrides `SKIRT_USE_SPEC: bool = false`, `SKIRT_HAS_AIR: bool = true`, and `SKIRT_HAS_WATER: bool = true`.
   - Kept synchronous `init()` compiling only the 3 generic baseline pipelines (`SKIRT_USE_SPEC: 0`) so initialization latency does not spike.
   - Scanned completed overview alpha (`waterMask`) in `uploadOverview()` (reset on `setRing()`, `resized()`, and `destroy()`) to track `#hasWater`.
   - Lazily compiled specialized `prepass` (`2` variants by `hasWater`) and `color` / `equal` (`4` variants by `(hasAir, hasWater)`) pipelines via `device.createRenderPipelineAsync` (falling back safely to generic baselines when absent, pending, or rejected), guarded by `#initToken` for stale-async / `destroy()` safety and cleared cleanly in `destroy()` (`0` steady-state per-frame `encode()` heap allocations).

2. **Fragment & Vertex Algebraic Trims (`packages/render/src/horizon-skirt/skirt.wgsl`)**
   - In `vsPrepass` / `fsPrepass`, packed `prevClip` into `PrepassVOut.prevUvW: vec3<f32>` (`vec3(0.5*(pc.w+pc.x), 0.5*(pc.w-pc.y), pc.w)`) so `fsPrepass` computes `motionUv = curUv - in.prevUvW.xy * (1.0 / in.prevUvW.z)` without carrying `vec4` clip interpolation or scale/bias ALU per fragment.
   - Gated the vertex `overviewAlbedo` water-mask fetch in `vs` and `vsPrepass` on `!SKIRT_USE_SPEC || SKIRT_HAS_WATER`.
   - Hoisted inverse span/ring denominators (`invSpanS`, `invSpanU`, `1.0 / f32(RADIAL_RINGS)`, `SKIRT_TWO_PI / f32(ANGULAR_SEGS)`, `invRingR`) out of per-vertex divisions.
   - In `fs`: gated direct sun lighting (`skirtWorldNormalFromSlopes`, `ndl`, `sunTerm`, `skyBounce`) and water sky-reflection / sun-glint specular on `sunVis > 0.0` (dynamic uniform guard honoring custom `sunDir[3]` overrides); gated `SKIRT_HAS_AIR` scatter/tint/specular terms via `const hasAir = ...`; and omitted water evaluation when `SKIRT_USE_SPEC && !SKIRT_HAS_WATER`.
   - Checked `#5060` TBDR dependency hazard: `OverviewSkirtPass` writes scene depth only during `prepass` and consumes read-only hardware depth (`depthCompare: 'equal'` or `'greater'`) without sampling scene textures in any shader stage, so no TBDR vertex-stage depth read occurs.

3. **16-Column Radial-Strip Tiled Index Order (`packages/render/src/horizon-skirt/geometry.ts`)**
   - Updated `buildSkirtIndices()` to tile indices into `SKIRT_INDEX_TILE_COLS = 16` radial strips to keep adjacent vertex shading hot in the post-T&L vertex cache while keeping quad `0` unchanged (`[0, stride, stride + 1, 0, stride + 1, 1]`).

4. **Ablated & Explicitly Rejected: `shader-f16`**
   - Tested enabling `shader-f16` (`vec3<f16>` / `f16` shade & prepass arithmetic) on Apple Metal 3 (`canF16 = true`). Measured **`+11.1%` to `+20.5%` GPU regression** across `prepass`, `equal`, and `color` due to `f32<->f16` conversion overhead around `rgba8unorm`/`f32` interpolants. Kept the clean `f32` path for both Metal 3 and SwiftShader.

5. **Unit Tests (`geometry.test.ts`, `pass.test.ts`)**
   - Added strip-tiling invariant assertions in `geometry.test.ts`.
   - Added unit coverage in `pass.test.ts` verifying lazy `(hasAir, hasWater)` async specialization, `SKIRT_HAS_WATER = 0` on land-only overview textures, graceful fallback on `createRenderPipelineAsync` rejection, and `#initToken` stale cancellation on `destroy()`.

## Apple Metal 3 Measurements (`origin/main` vs `HEAD`)

Measured with `final-verify-skirt.mts` in headless Chromium WebGPU on Apple Metal 3 (solo `[gpu-lock]`, timestamp-query quantization disabled, `3` warmed `ABBA` cycles × `12` timed draws per turn = `36` samples/variant/stage):

### `2560x1440` (`rgba16float` color + `rgba8unorm` normalRoughness + `rg16float` motion)
| Scene | `prepass` (main -> HEAD, p10) | `equal` (main -> HEAD, p10) | `color` (main -> HEAD, p10) | Color Parity (`rgba16float`) | Normal / Motion Parity |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ocean_noon` (`AIR=1, WATER=1`) | `0.0846 -> 0.0758 ms` (**`-10.39%`**) | `0.1151 -> 0.1003 ms` (**`-12.82%`**) | `0.1071 -> 0.1068 ms` (`-0.27%`, p50 `-0.41%`) | `diffPx=6`, `gt1e3=0`, `maxAbs=4.88e-4` | `normal diffPx=0`; `motion gt1e-4=0`, `maxAbs=2.62e-6` |
| `land_noon` (`AIR=1, WATER=0`) | `0.0713 -> 0.0704 ms` (`-1.29%`) | `0.0735 -> 0.0750 ms` (`+1.98%` / `1920x1080 -5.67%`) | `0.0721 -> 0.0677 ms` (**`-6.01%`**) | `diffPx=23`, `gt1e3=0`, `maxAbs=4.88e-4` | `normal diffPx=0`; `motion gt1e-4=0`, `maxAbs=2.62e-6` |
| `ocean_night` (`AIR=1, WATER=1, sunVis=0`) | `0.0933 -> 0.0923 ms` (`-1.12%`) | `0.1195 -> 0.0827 ms` (**`-30.78%`**) | `0.1150 -> 0.0837 ms` (**`-27.17%`**) | `diffPx=0`, `gt1e3=0`, `maxAbs=0` (bit-exact) | `normal diffPx=0`; `motion gt1e-4=0`, `maxAbs=2.62e-6` |
| `mixed_noon` (`AIR=1, WATER=1`) | `0.1037 -> 0.1023 ms` (`-1.32%`) | `0.0873 -> 0.0847 ms` (`-3.01%`) | `0.0830 -> 0.0820 ms` (`-1.20%`, p50 `-3.21%`) | `diffPx=23`, `gt1e3=0`, `maxAbs=4.88e-4` | `normal diffPx=0`; `motion gt1e-4=0`, `maxAbs=2.62e-6` |
| `vacuum_land_noon` (`AIR=0, WATER=0`) | `0.1037 -> 0.1010 ms` (`-2.65%`) | `0.0922 -> 0.0915 ms` (`-0.86%`) | `0.0846 -> 0.0825 ms` (`-2.51%`) | `diffPx=23`, `gt1e3=0`, `maxAbs=4.88e-4` | `normal diffPx=0`; `motion gt1e-4=0`, `maxAbs=2.62e-6` |

### `1920x1080`
| Scene | `prepass` (p10) | `equal` (p10) | `color` (p10) |
| :--- | :--- | :--- | :--- |
| `ocean_noon` | `0.0721 -> 0.0712 ms` (`-1.27%`) | `0.0947 -> 0.0813 ms` (**`-14.08%`**) | `0.0863 -> 0.0857 ms` (`-0.77%`) |
| `land_noon` | `0.0632 -> 0.0619 ms` (`-2.11%`) | `0.0654 -> 0.0617 ms` (`-5.67%`) | `0.0501 -> 0.0487 ms` (`-2.66%`) |
| `ocean_night` | `0.0539 -> 0.0521 ms` (`-3.40%`) | `0.0737 -> 0.0506 ms` (**`-31.37%`**) | `0.0775 -> 0.0481 ms` (**`-37.99%`**) |
| `mixed_noon` | `0.0724 -> 0.0719 ms` (`-0.75%`) | `0.0594 -> 0.0568 ms` (`-4.28%`) | `0.0583 -> 0.0584 ms` (`+0.14%`, p50 `-6.71%`) |
| `vacuum_land_noon` | `0.0566 -> 0.0554 ms` (`-2.13%`) | `0.0482 -> 0.0455 ms` (`-5.62%`) | `0.0396 -> 0.0383 ms` (`-3.26%`) |

## Verification

- `pnpm --filter @arcward/render exec biome check src/horizon-skirt/`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/`: PASS (`2/2` files, `13/13` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/horizon-skirt/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `248ms`, `[horizon-skirt] encodeMs=0.007`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
