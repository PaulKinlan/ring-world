# 2026-12-09 — `render-weather` (`#1298`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Spec:** [`docs/tasks/render-weather.md`](../tasks/render-weather.md)
- **Design:** [`docs/design/23-weather-atmosphere-water.md`](../design/23-weather-atmosphere-water.md), [`docs/design/30-accessibility.md`](../design/30-accessibility.md), [`docs/design/34-rendering-pipeline.md`](../design/34-rendering-pipeline.md)
- **Issue:** `#1298`
- **PR:** `#1301`

## What Was Built

Implemented the `?flags=weather-precip` WebGPU precipitation, wet-surface sheen, and WCAG 2.2 SC 2.3.1-bounded lightning pass (`packages/render/src/weather/` + `apps/web/src/flags/weather-precip.{ts,test.ts}`):
- `packages/render/src/weather/types.ts`: `WEATHER_PRECIP_FLAG = 'weather-precip'`, `WEATHER_PASS_ORDER = PASS_ORDER.clouds + 20` (`330`), structural `WeatherRenderSample` mirror of `worldgen-weather` (`#1269`) avoiding forbidden Layer 6 -> Layer 4 package dependencies, `WeatherDebugOverride`, `WeatherVisualState`, and `WEATHER_UNIFORM_FLOATS = 20`.
- `packages/render/src/weather/model.ts`: pure zero-allocation CPU visual solver `evaluateWeatherVisualInto` and `evaluateLightningPulse` (`3.5 s` bucket cadence <= `0.29 Hz << 3 Hz`, smooth `30 ms` onset / `140 ms` decay, `LIGHTNING_MAX_INTENSITY = 0.18` ensuring `deltaL < 0.08 < 0.10` WCAG threshold), `> 5 * H` (`airDensity < 0.007`) thin-air suppression, and finite uniform packer `packWeatherUniforms`.
- `packages/render/src/weather/weather.wgsl`: fullscreen reversed-Z depth-aware pass (`textureDimensions(depthTex)` dynamic-res safe, zero `dpdx`/`dpdy`/`fwidth`), 3 parallax screen-anchored rain/snow/dust sheet layers occluded cleanly against foreground geometry, wet-surface grazing ground sheen within `140 m`, and sky lightning illumination.
- `packages/render/src/weather/pass.ts`: auto-discovered `WeatherPass` with `#initToken` async init cancellation, `try/finally` around `rp.end()`, zero-draw fast-skip on clear/vacuum scenes, pre-allocated GPU uniform/bind-group state, and `sharedColorPass` coalescing using `targets.internalWidth/internalHeight`.
- `apps/web/src/flags/weather-precip.{ts,test.ts}`: lazy `?flags=weather-precip` feature flag with zero cost when disabled (`0` edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/src/weather-terminator/**`, or `packages/render/src/index.ts`).

## Verification

All checks below ran after the final edit:

- `pnpm biome check`: `7` files checked, `0` errors, `0` warnings.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`.
- `pnpm turbo run typecheck lint --affected`: `4/4` tasks PASS (`1.054 s`).
- `pnpm --filter @arcward/render exec vitest run --project node src/weather/weather.test.ts`: `4/4` PASS (`WeatherPass CPU model+pack = 601 ns/frame` norm via `measureBudget`, WCAG `<= 1 pulse / 3.5s` & `deltaL < 0.10`, Node mock GPU lifecycle + `try/finally` safety).
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/weather-precip.test.ts`: `1/1` PASS (`allFlags()` uniqueness + `discoverPasses()` flag gating).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/weather/pass.browser.test.ts`: `2/2` PASS (`1.42 s`, `154 ms` WebGPU test: clear fast-skip, rain+flash, snow, dust, vacuum fast-skip, `0` WebGPU errors).
- `pnpm --filter @arcward/web build`: PASS (`520` modules in `500 ms`).

## Needs Real GPU Bench

- `PR #1301` carries `needs-gpu-check` pending dedicated full-stack `pnpm bench` Metal 3 GPU pass timestamping (`<= 0.40 ms` hero / `<= 0.20 ms` laptop) + live preview check behind `?flags=weather-precip`.
