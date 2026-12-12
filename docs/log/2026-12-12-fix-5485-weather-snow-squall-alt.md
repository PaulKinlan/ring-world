# Fix: `render-weather` `snowSquallHero` Altitude Below Cloud-Deck Precipitation Ceiling (#5485)

- **Date:** 2026-12-12
- **Issue:** `#5485`
- **Branch:** `antigravity/fix-5485-weather-snow-squall-alt`

## Root Cause

`tools/bench/gpu-checks/render-weather.ts` placed `snowSquallHero` (`weather-snow-squall-hero`) at `alt=3200` (`h: 3_200 m`). After commit `db1818cf2` (`#5223`/`#5247`) introduced cloud-deck precipitation gating in `packages/render/src/weather/model.ts` (`CLOUD_PRECIP_FADE_START_M = 1_800`, `CLOUD_PRECIP_CEILING_M = 2_500`), `h = 3,200 m` evaluated `cloudAltAtten = 0` and `precipRate = 0`, causing `WeatherPass` to skip drawing and record `p50=0, p95=0, max=0`.

## Changes

- **`tools/bench/gpu-checks/render-weather.ts`:**
  - Exported `CLOUD_PRECIP_FADE_START_M = 1_800` and `CLOUD_PRECIP_CEILING_M = 2_500` constants documenting the cloud-deck precipitation ceiling.
  - Lowered `snowSquallHero` (`address` and both keyframes) from `h = 3_200 m` (`alt=3200`) to `h = 1_750 m` (`alt=1750`), sitting cleanly below `CLOUD_PRECIP_FADE_START_M` (`cloudAltAtten = 1.0`) while remaining below freezing (`roughTemp <= 0.5 °C` at `t=0.05` night) so `WeatherPass` actively renders snow particles.
- **`tools/bench/gpu-checks/render-weather.test.ts`:**
  - Updated `snowSquallHero` altitude assertion to `1_750` / `alt=1750` and added explicit regression assertions that every `snowSquallHero` keyframe stays `<= CLOUD_PRECIP_FADE_START_M` and `< CLOUD_PRECIP_CEILING_M`.

## Live Apple Metal 3 Verification

Ran `node --experimental-strip-types tools/bench/gpu-checks/render-weather.ts --headless` (Chrome 159.0.8154.6, Apple Metal 3):
- **`weather-snow-squall-hero` (1440p high):** **69 frames, `p50 = 1.216 ms`, `p95 = 3.764 ms`, `max = 4.212 ms`, 0 errors** (previously `0.000 ms` across all frames; non-zero snow rendering restored; standalone pass `p95` optimization is tracked separately in `#5409`).
- **`weather-clear-skip-hero` (1440p high, `h = 52_000 m`):** 70 frames, `p50 = 0`, `p95 = 0`, `max = 0`, 0 errors (fast-skip preserved).
- **WCAG `<= 3 Hz` flash gate:** `passed: true` (`0` flashes/s across both flash scenes).
- **`weather-rain-storm-laptop`:** `p50 = 1.953 ms`, `p95 = 2.046 ms` (pre-existing `#5409`, out of scope for `#5485`).

## Checks

- `pnpm --filter @arcward/tool-bench exec vitest run gpu-checks/render-weather.test.ts`, `typecheck`, `lint`: passed cleanly.
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` run on latest commit (recorded on PR).
