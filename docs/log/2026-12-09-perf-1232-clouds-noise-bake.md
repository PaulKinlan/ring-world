# Session log — Issue #1232: Workgroup-cached & box-pruned 3D Perlin-Worley cloud noise bake (`packages/render/src/clouds/noise.ts`)

- **Tool / model:** `[antigravity gemini-4-neon-xhigh]` (`@render-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-1232-clouds-noise-bake`
- **Closes:** `#1232`

## Problem & Metal 3 profile (`origin/main@f30648c1`)

Profiling `packages/render/src/clouds/` compute shaders on Apple Metal 3 with unquantized Dawn `timestamp-query` showed steady-state passes were already tiny (`CLOUD_WEATHER_WGSL` `128²` = `0.013 ms`, `CLOUD_SHADOW_COMPUTE_WGSL` `256²` = `0.046 ms`), while the startup 3D Perlin-Worley bake (`bakeShape` `128³ = 2,097,152` voxels) ran **113 independent 3D hash evaluations per voxel (~237M hashes total)** (`4 × 8` `hash1u3` + `3 × 27` `hash3u` + `243` `% pi` integer modulos per thread), taking **`2.430 ms`** p50 on Metal 3 (and correspondingly longer on SwiftShader CPU CI).

Because `bakeShape` dispatches `@workgroup_size(4, 4, 4)` on `128³`, every one of the 64 threads in a workgroup lies inside the **same single lattice cell** for all 7 octaves (`p4/p8/p16/p32` and `w4/w8/w16`), and spans only a compact sub-box `[boxLo, boxHi]` of each Worley cell (`1/8`, `1/4`, `1/2` per axis).

## Changes

- **`packages/render/src/clouds/noise.ts` (`CLOUD_NOISE_BAKE_WGSL`):**
  - Added `var<workgroup>` cooperative caching in `bakeShape` (`dims >= 128`, power-of-two cubic) so threads `0..63` compute all 32 Perlin corners and all `3 × 27` Worley feature points once per workgroup (64× fewer hashes, zero `% pi` divisions) with top-level uniform `workgroupBarrier()`s.
  - Added exact workgroup-uniform AABB squared-distance pruning (`boxMinD2(p, lo, hi) <= min_k boxMaxD2(p_k, lo, hi) + 1e-4`), compacting unreachable Worley neighbors before the 64-thread distance loop.
  - Applied the same workgroup cache + pruning to `bakeDetail` (`32³`, caching `w4`, `w8`, and the `4×4×4 = 64`-cell neighborhood for `w16`).
  - Kept the exact scalar fallback branch for non-power-of-two / small test dimensions (`4³`, `12³`).
- **`packages/render/src/clouds/noise.browser.test.ts`:**
  - Exhaustive WebGPU parity check comparing optimized vs scalar reference across all `8,388,608` bytes of `128³` shape (`maxDiff <= 1`, `< 0.0002%` 1-LSB FMA rounding ties), `131,072` bytes of `32³` detail (`0` diffs), and `12³` non-power-of-two fallback volumes (`0` diffs), plus `@arcward/perfkit` `measureBudget` timing and `0` WebGPU validation errors.

## Measurements (`apple · metal-3`, Apple M4 Pro, headless Chromium, `errors: []`)

| Kernel | Before (Dawn GPU p50) | After (Dawn GPU p50) | Speedup | Parity across full volume |
| --- | ---: | ---: | ---: | --- |
| `bakeShape` (`128³`) | `2.430 ms` (`min 2.199`, `max 3.246`) | **`0.824 ms`** (`min 0.785`, `max 1.128`) | **`2.95×`** | `maxDiff = 1/255` on `15 / 8,388,608` bytes (`0.00018%`) |
| `bakeDetail` (`32³`) | `0.026 ms` (`min 0.025`, `max 0.036`) | **`0.019 ms`** (`min 0.019`, `max 0.019`) | **`1.38×`** | **`0 / 131,072` byte diffs** |

- Vitest `chromium-isolated` `measureBudget` (`bakeShape 128³` end-to-end wall + `onSubmittedWorkDone`): **`1.60 ms`** (`normalisedMs = 1.60 ms`, `runnerFactor = 1.00`).

## Checks run

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm turbo run typecheck lint --affected`: **PASS** (`4/4` tasks, `@arcward/render` `368/368` + `@arcward/web` `219/219`)
- `pnpm --filter @arcward/web build`: **PASS** (`495` modules, `492 ms`)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/`: **PASS** (`3/3` files, `28/28` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/noise.browser.test.ts src/clouds/pass.browser.test.ts`: **PASS** (`2/2` files, `4/4` tests in `2.22 s`, `shadowRelErr = 0.17%`, `0` WebGPU errors)
