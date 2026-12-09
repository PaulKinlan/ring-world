# Session log — Issue #1987: Fix `tools/bench/gpu-checks/render-weather.ts` active storm placement & non-zero `gpu.weather` gate

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-1987-render-weather-bench`
- **Issue:** `Closes #1987`
- **PR:** `#2107`

## Root Cause Found

1. **Silent `0.000 ms` early-outs (`WeatherPass.encode()`):** On `origin/main`, `rainStormLaptop`, `snowSquallHero`, and `hifiStormFlashHero` all had `keyframes: []`, leaving the camera at `(s=0, u=0)` where `evaluateWeatherVisualInto` returns `precipKind = 'none', precipRate = 0, wetSurface = 0, lightningFlash = 0`, so `WeatherPass` early-outed with `lastDrawn = false` (`gpu.weather = 0.000 ms`). Meanwhile `rainStormLaptop` (`storm-span?class=small&t=0.25&alt=40`, `timeForT = 1875.89 s` at `s=0`) and `thunder-ring` (`t=0.05`, `timeForT = 487.79 s`) shift wave phase along `floorMod(safeS - 14 * safeTime, circ)`.
2. **Coalescing vs. uncoalesced `gpu.weather` budgets:** Explicit `no-render-hifi` + `no-render-atmosphere` flags are needed so an upstream depthless `sharedColorPass` does not absorb `WeatherPass` into another pass's GPU timestamp. When standalone uncoalesced, `WeatherPass` opens its own fullscreen `rgba16float` `loadOp: 'load' + storeOp: 'store'` pass, paying fixed Metal 3 TBDR tile load/store DRAM traffic (`~0.46 ms` p50 @ 1080p, `~0.86 ms` p50 @ 1440p in `PR #2037`) in addition to the `+0.03..+0.29 ms` marginal shader cost (`COALESCED_LAPTOP_WEATHER_BUDGET_MS = 0.2`, `COALESCED_HERO_WEATHER_BUDGET_MS = 0.4` in `docs/tasks/render-weather.md`).

## Changes (`3` files; zero `@arcward/*` runtime dependencies, zero edits to `packages/render/src/weather/**`, `packages/core`, or `pnpm-lock.yaml`)

- **`tools/bench/gpu-checks/render-weather.ts`:**
  - Positioned `rainStormLaptop` (`storm-span?class=small&t=0.25&alt=40`) in deterministic peak active rain + wet ground sheen (`ts0: 215_000, u: 188_094, h: 40`, `precipKind: 'rain'`, `precipRate: 1.0`, `wetSurface: 0.85`), updated `hifiStormFlashHero` to the matching storm valley, updated `screenshots[0].address` to `/r/storm-span/far-dun/-2.56,24.593?t=0.25&look=0,5&alt=40&class=small` (`precipRate: 0.865, wetSurface: 0.735`), and positioned `snowSquallHero` (`thunder-ring?class=small&t=0.05&alt=3200`) in deterministic peak active snow (`ts0: 21_500, u: 153_611, h: 3_200`, `precipKind: 'snow'`, `precipRate: 1.0`).
  - Added explicit `no-render-hifi` and `no-render-atmosphere` flags on standalone GPU-timed scenes (`rainStormLaptop`, `snowSquallHero`, `clearFastSkipHero`) and pinned `clearFastSkipHero` (`pale-span`) above `> 5H` (`h: 52_000`, `airDensity: 0.0009`).
  - Extracted shared `assertActiveWeatherPass` helper inside `validateWeatherBenchSummary()` requiring `count > 0 && p95 > 0 && max > 0` on both active storm scenes (rejecting `0.000 ms` zero-draw / coalesced false positives), `count > 0 && max <= 0.05 ms` on `clearFastSkipHero`, `flashPassed === true`, and standalone uncoalesced `p95` budgets (`LAPTOP_WEATHER_BUDGET_MS = 2.0`, `HERO_WEATHER_BUDGET_MS = 2.5`) while documenting coalesced M3 budgets (`0.20` / `0.40 ms`).
- **`tools/bench/gpu-checks/render-weather.test.ts`:**
  - Added Layer-8 Vitest unit tests verifying non-empty keyframes, active storm coordinates/flags, rejection of `0.000 ms` active storm results, missing or non-zero `> 5H` skip results, over-budget results, and WCAG flash failures, plus acceptance of measured Metal 3 summaries (`0` raw `performance.now()` calls).

## Verification (`antigravity/fix-1987-render-weather-bench`)

- **Real GPU (`node --experimental-strip-types tools/bench/gpu-checks/render-weather.ts --headless` on `apple · metal-3`, `Chrome 159.0.8154.6`, `errors: []`, `exit 0`):**
  - `weather-rain-storm-laptop` (`1920x1080`, `low`, `ts0=215_000, u=188_094, h=40`): `count=73, p50=0.602 ms, p95=1.67 ms, p99=3.083 ms, max=3.146 ms` (`<= 2.00 ms` standalone `p95` budget).
  - `weather-snow-squall-hero` (`2560x1440`, `high`, `ts0=21_500, u=153_611, h=3_200`): `count=73, p50=0.976 ms, p95=1.457 ms, p99=1.708 ms, max=1.735 ms` (`<= 2.50 ms` standalone `p95` budget).
  - `weather-clear-skip-hero` (`2560x1440`, `high`, `h=52_000 m > 5H`): `count=73, p50=0 ms, p95=0 ms, p99=0 ms, max=0 ms` (`<= 0.05 ms`).
  - WCAG 2.2 SC 2.3.1 `runFlashCheck` (`1280x720`): `flashPassed: true` (`weather-rain-storm-laptop` `54` frames, `1` regional flash/s `<= 3 Hz`, `maxDeltaL: 0.1520`; `weather-hifi-storm-flash-hero` `39` frames, `0` flashes/s, `maxDeltaL: 0.0586`).
- **Off-GPU checks:** Verified post-final edit via `biome check`, `@arcward/tool-bench typecheck`, `@arcward/tool-bench` Vitest (`9/9` files, `44/44` tests), `node tools/check/src/cli.ts`, and `turbo run typecheck lint --affected` (`6/6`).
