# 2026-12-09 — `WeatherPass` Phase 2 Real Apple Metal 3 Optimization (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, agent `render-terrain`)
- **Branch:** `antigravity/perf-736-render-weather-phase2-metal3` (branched from `origin/main` at `7e898e44`)
- **Owned Scope:** `packages/render/src/weather/{pass.ts,weather.wgsl,weather.test.ts}` and this log (`0` edits to `apps/web/src/weather/`, `terrain/`, `water/`, `clouds/`, `resolve/`, `post/`, `shadows/`, `sky/`, `trees/`, `groundcover/`, `atmosphere-hifi/`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## Optimizations (`packages/render/src/weather/`)

1. **Asynchronous pipeline specialization (`pass.ts` `#pipelineFor`, `weather.wgsl` `W_USE_SPEC` / `W_KIND` / `W_HAS_WET` / `W_HAS_FLASH`):**
   - `init()` still compiles only the exact 2 baseline pipelines (`depthless` and `readOnlyDepth`) via `createSharedColorPipelines` with `W_USE_SPEC = false` (dynamic uniforms, preserving `init` tests and frame-0/sync-device fallback).
   - `encode()` resolves `#pipelineFor(device, specKind, hasWet, hasFlash, isRoDepth, fallback)` across a fixed 32-slot cache (`0` steady-state heap allocations), asynchronously compiling specialized variants (`W_USE_SPEC: 1`, `W_KIND: 0..3`, `W_HAS_WET: 0|1`, `W_HAS_FLASH: 0|1`) with `#initToken` cancellation and unhandled-rejection protection on `destroy()`/re-`init()`.
   - When `precipRate <= 1e-4`, `specKind` folds to `0` so wet-only and flash-only frames eliminate all 3 precipitation loops (`rainLayer`, `snowLayer`, `dustLayer`).
   - When `W_KIND == 0u && !W_HAS_WET` (`flash_only`), `fs` skips `unprojectReversedZ` and `length(rel)` completely (requiring only `depth > 1e-6`).
2. **Bit-exact fragment early-outs (`weather.wgsl`):**
   - `rainLayer`: moves the second hash `r1 = wxHash21(cid, salt ^ 0x9e3779b9u)` AFTER `if (r0 > 0.42) { return 0.0; }` (skipping 58% of `r1` hashes) and checks `if (dx >= 0.065) { return 0.0; }` BEFORE `sin(clamp(f.y, 0.0, 1.0) * 3.14159265)` (skipping ~87% of remaining `sin()` calls).
   - `snowLayer`: moves `r1 = wxHash21(cid, salt ^ 0x85ebca6bu)` AFTER `if (r0 > 0.34) { return 0.0; }` (skipping 66% of `r1` hashes) and checks `let dist2 = dot(d, d); if (dist2 >= 0.0256) { return 0.0; }` BEFORE `sqrt(dist2)` and `smoothstep(0.02, 0.16, dist)` (skipping ~92% of remaining `sqrt` + `smoothstep` ops).
   - `fs` (`dust` sky-band exit): when `W_USE_SPEC && W_KIND == 3u && !W_HAS_WET && !W_HAS_FLASH && (1.0 - uv.y) >= 0.92`, returns `vec4<f32>(0.0)` before `textureLoad(depthTex, ...)` and `unprojectReversedZ`.

## Rejected Approaches (Measured on Apple Metal 3 & Parity Checked)

- **Approximate rain polynomial (`1.0 - u * u * (3.0 - 2.0 * u)` + `sin(f.y * PI)`):** Caused `2,729` `rgba16float` `bitDiffs` (`maxAbs = 0.000488`) vs baseline `smoothstep`; keeping exact `smoothstep(0.0, 0.065, dx)` + `clamp(f.y, 0.0, 1.0)` achieved `0` `bitDiffs`.
- **Squared distance `dist2 = dot(rel, rel)` in `fs`:** Caused `42` `bitDiffs` (`maxAbs = 0.000244`) on `rain_storm` near `dist = 140 m` and failed to beat `specF32` on Metal 3 (`abSpecDist2` vs `abSpecFast` in Round 5).
- **Partial `shader-f16` color accumulation (`specF16` vs `specF32`, Round 7):** Added `612,262` `bitDiffs` (`maxAbs = 0.000488`) on `rain_storm` with nearly identical timings (`-0.74%` vs `-0.71%` pairedMedPct at `1440p` `rain_storm`).
- **Passing `rightWind`/`shear` via vertex `@interpolate(flat)` (`specFlat`, Round 6):** Produced `9` `bitDiffs` (`maxAbs = 0.000244`) and slower `rain_storm` `p50` (`-0.49%` vs `-4.61%`).

## Real Apple Metal 3 Measurements & Parity (`apple / metal-3`)

1. **Isolated `A vs A` (`selfCheck`) noise floor (`ablate-weather-r7.mts`, 5 isolated render targets, `n = 40`, `errors = []`):**
   - `2560x1440_rain_storm` `+0.04%` `pairedMedPct`; `2560x1440_snow` `+0.04%`; `2560x1440_dust` `0.00%`; `1920x1080_rain_storm` `+0.01%`.
2. **Live `WeatherPass` (`switchedToSpecialized: true`) vs `origin/main` ABBA (`ablate-weather-final.mts`, `n = 40`, `errors = []`):**

| Scene | `origin/main` p10 / p50 (ms) | Branch p10 / p50 (ms) | `dP10` / `dP50` / `pairedMedPct` | `rgba16float` Parity (`bitDiffs` / `maxAbs`) |
| --- | --- | --- | --- | --- |
| `2560x1440_rain_storm` | `0.3825` / `0.6975` | `0.3448` / `0.7315` | **`-9.86%`** / `+4.87%` / **`-0.51%`** | **`0` / `0`** |
| `2560x1440_rain_only` | `0.3430` / `0.6270` | `0.3091` / `0.5948` | **`-9.88%` / `-5.14%` / `-2.71%`** | **`0` / `0`** |
| `2560x1440_snow` | `0.3965` / `0.6608` | `0.3226` / `0.6286` | **`-18.64%` / `-4.87%` / `-2.76%`** | **`0` / `0`** |
| `2560x1440_dust` | `0.3345` / `0.6166` | `0.2957` / `0.6342` | **`-11.60%`** / `+2.85%` / **`-3.07%`** | **`0` / `0`** |
| `2560x1440_flash_only` | `0.2390` / `0.3851` | `0.2189` / `0.3057` | **`-8.41%` / `-20.62%` / `-5.49%`** | **`0` / `0`** |
| `1920x1080_rain_storm` | `0.2024` / `0.3945` | `0.1991` / `0.3900` | **`-1.63%` / `-1.14%` / `-0.59%`** | **`0` / `0`** |

3. **Metal 3 Browser Test:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/weather/pass.browser.test.ts` — **1/1 file, 2/2 tests PASS (`200ms` test / `1.63s` total)**.

## Verification (Post-Final-Edit)

Run after the final edit below: `biome check`, `@arcward/render tsc --noEmit`, `src/weather/` Node Vitest (`2/2`, `8/8`), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build`.
