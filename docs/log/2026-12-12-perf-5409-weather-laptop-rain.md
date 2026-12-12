# 2026-12-12 — Perf #5409: Bring standalone laptop rain `gpu.weather` p95 below 2.00 ms on Apple Metal 3

**Issue:** #5409  
**Branch:** `antigravity/perf-5409-weather-laptop-rain`  
**Author:** Antigravity (Gemini)  
**Scope:** `packages/render/src/weather/{weather.wgsl,pass.ts,weather.test.ts}`, `docs/log/2026-12-12-perf-5409-weather-laptop-rain.md`

## Root Cause

On Apple Metal 3 (`apple · metal-3`, `timestamps: true`), the standalone uncoalesced `weather-rain-storm-laptop` scene (`1920x1080`, `quality: 'low'`, `no-render-hifi,no-render-atmosphere,render-sky,weather-precip`) exceeded the `2.00 ms` standalone `gpu.weather` p95 budget (`2.045 ms` baseline; `#5409` reported `2.042 ms` / `2.131 ms`):

1. `weather.wgsl` executed `unprojectReversedZ` (4x4 matrix multiply + division + `length(rel)`) on every solid terrain pixel in the viewport (`depth > 1e-6`), even though uncoupled wet sheen only extends to `140 m`, rain/snow occlusion to `22 m`, and dust to `3.5 m`.
2. Frame-uniform math (`cos`/`sin` of camera pitch, `wxSafeNorm3` on sun and view vectors, `starCatchlight`, `dayFactor`, `precipLight`, `nightAlphaScale`, `tintH`, `starColH`, and precipitation fall phases) plus an unguarded `sin()` in `gustWave` ran per fragment across all `2,073,600` pixels even when `?flags=weather-coupled` was off.
3. Pipeline specialization omitted `W_COUPLED` and `W_LOW_QUALITY`, leaving coupled storm-front/directional-lightning branches live in the compiled fragment shader (increasing register pressure) and running all 3 parallax rain layers on `quality: 'low'`.
4. Pixels with zero precipitation, wet-sheen, and lightning contribution (~93% of non-flash pixels) still executed `clampWeatherHdr` and `rgba16float` ROP blend/writeback instead of `discard`.

## Fix

- **`packages/render/src/weather/weather.wgsl` & `pass.ts`:**
  - Added compile-time specialization constants `W_COUPLED` and `W_LOW_QUALITY` (`pass.ts` `#specPipes` expanded to 128 lazy slots), dead-code-eliminating all World-Coupled Living Storms code when uncoupled and selecting a density-rebalanced 2-layer parallax rain/snow tier on `quality: 'low'` (3 layers + optional 4th coupled layer unchanged on `quality: 'high'`).
  - Hoisted frame-uniform trig, safe normalizations, pre-lit precipitation color, and per-layer fall phases into `vs()` via `@interpolate(flat)` varyings (`motion`, `tintAndLight`, `precipColAndAlpha`, `fallPhase`), binding frame & weather uniforms to `GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT`.
  - Added an exact reversed-Z depth gate (`dist >= REVERSED_Z_NEAR_M / depth`) so uncoupled pixels beyond `140 m` (wet), `22 m` (rain/snow), or `3.5 m` (dust) skip `unprojectReversedZ` and `length(rel)`.
  - Replaced float division in `wxHash21` with exact power-of-2 multiply (`* 5.960464477539063e-8`), avoided duplicate `fract(p)`, and added zero-contribution `discard` before `clampWeatherHdr` to skip blend/writeback on empty pixels.
- **`packages/render/src/weather/weather.test.ts`:** Updated specialization assertions for `W_COUPLED` and `W_LOW_QUALITY`, and added regression tests verifying `W_LOW_QUALITY`/`W_COUPLED` pipeline keys, vertex flat varyings, reversed-Z depth gating, and zero-alpha `discard`.

## Apple Metal 3 Measurements (`apple · metal-3`, `timestamps: true`)

Command: `pnpm bench --gpu-check render-weather --headless` / `node --experimental-strip-types tools/bench/gpu-checks/render-weather.ts --headless`

| Run | Scene (`1920x1080`, `low`) | `count` | `p50` | `p95` | `p99` | `max` | `2.00 ms` budget | WCAG flash (`1280x720`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Baseline (`origin/main`) | `weather-rain-storm-laptop` | — | — | `2.045 ms` | — | — | **FAIL** | PASS |
| After (final shader, clean run) | `weather-rain-storm-laptop` | `67` | `1.672 ms` | **`1.756 ms`** | `1.860 ms` | `1.860 ms` | **PASS (-14%, max < 2.00 ms)** | PASS (`0` flashes/s, `maxDeltaL=0.047`) |
| After (prior run, low load) | `weather-rain-storm-laptop` | `67` | `0.736 ms` | **`1.416 ms`** | `1.802 ms` | `1.824 ms` | **PASS (-31%, max < 2.00 ms)** | PASS (`0` flashes/s, `maxDeltaL=0.047`) |
| After (`clearFastSkipHero`, 1440p) | `weather-clear-skip-hero` | `71` | `0.000 ms` | `0.000 ms` | `0.000 ms` | `0.000 ms` | **PASS (`<= 0.05 ms`)** | — |

- `packages/render/src/weather/pass.browser.test.ts` (WebGPU): `4/4` PASS (`f16=true`, `sw=false`, `frozenDiff=0`, `frame best=0.055 ms`, `norm=0.055 ms`).

*(Note: Once `weather-rain-storm-laptop` passed the `2.00 ms` gate, the benchmark surfaced a pre-existing `tools/bench/gpu-checks/render-weather.ts` defect where `snowSquallHero` at `alt=3200 m` sits above `CLOUD_PRECIP_CEILING_M = 2500 m` from `#5223`/`#5247` and records `0.000 ms`; filed separately as `#5485` to stay strictly inside `packages/render/src/weather/**`.)*

## Verification

- `biome check` across modified weather files: PASS.
- `@arcward/render` Node unit tests (`weather.test.ts`, `pass.test.ts`, `dust.test.ts`) and browser WebGPU test (`pass.browser.test.ts`): PASS.
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on the latest commit with `origin/main` merged in: recorded in PR check comment.
