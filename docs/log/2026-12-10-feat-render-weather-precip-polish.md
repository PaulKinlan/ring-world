# 2026-12-10 — M3/M5 Precipitation, Rain/Snow & Storm Atmosphere Render Polish (`?flags=weather-precip`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-weather-precip-polish`
**Refs:** `#1298`, `#4963`

## What I Built
Polished the M3/M5 Weather Precipitation & Storm Atmosphere pass strictly inside `packages/render/src/weather/**`, preserving 100% of existing rain/snow/dust, wet-surface, WCAG lightning, and `?flags=weather-coupled` invariants:

- **Dual `shader-f16` + `f32`, Star-Tinted Catchlights & Hue-Preserving HDR Cap (`weather.wgsl`, `pass.ts`):**
  - Exported `buildWeatherShaderWgsl(useF16)`, `WEATHER_SHADER_F16_WGSL`, `WEATHER_HDR_CAP = 1.6`, and `usingF16` getter on `WeatherPass` (reset in `destroy()`).
  - Replaced legacy `pow(max(omz, 1e-6), 2.2)` with power-free grazing curve `omz * omz * (0.82 + 0.18 * omz)` (zero `pow()`, zero derivatives, strictly ordered `smoothstep(lo < hi)`), added power-free star-tinted forward-scatter raindrop & snowflake catchlights (`0` at night), and wrapped output in hue-preserving `clampWeatherHdr(rgb: wvec3)` (`<= 1.6`).
- **Pass-Level `reducedMotion`, Strict Vacuum Honesty & Standalone Viewport (`model.ts`, `pass.ts`):**
  - Exported `WEATHER_VACUUM_DENSITY_CUTOFF = 0.05` so thin vacuum rings (`density <= 0.05`) are strictly `0`-draw across precipitation, haze, wet sheen, and lightning.
  - Added `WeatherPassOptions { reducedMotion?: boolean }`, `reducedMotion` getter, and `setReducedMotion(reduced)` locking precipitation & lightning time to `0` for an exact `0`-byte pixel freeze across advancing `timeS`.
  - Upgraded standalone `beginRenderPass` to guard `!ctx.colorView || !ctx.encoder`, call 5-arg `applySharedColorViewport(...)`, and clear `#colorAttachment.view` inside nested `try / finally`; added `ctx.ring ?? this.#ring`, `pendingSpecializedPipelineCount`, and `waitForPendingPipelines()`.

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `wgsl`, `perf-now`, `pr-quality-guards`)
- `biome check packages/render/src/weather/`: **6 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/weather/` + `src/frame/passes.test.ts`): **3/3 files, 12/12 PASS (`1.02 s`, `WeatherPass CPU model+pack = 383 ns/frame`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/weather/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`651 ms`, `0` GPU validation errors, `f16=true`, `sw=false`)** — exact `0`-byte `reducedMotion` freeze across `+60 s` (`frozenDiff=0`), strict `density <= 0.05` vacuum `0`-draw skip, `frame best = 0.070 ms (norm = 0.070 ms, 5.7× under 0.40 ms real budget)`.
