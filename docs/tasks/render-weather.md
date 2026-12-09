---
id: render-weather
title: "Screen-anchored GPU rain/snow/dust sheets, wet-surface sheen, and WCAG-safe lightning flash"
milestone: M3
wave: 16
package: packages/render
owns:
  - packages/render/src/weather/**
  - apps/web/src/flags/weather-precip.ts
  - apps/web/src/flags/weather-precip.test.ts
  - tools/bench/gpu-checks/render-weather.ts
depends_on: [worldgen-weather, render-core, light, m1-integration]
critical_path: false
size: M
design: [04-rendering.md, 23-weather-atmosphere-water.md, 30-accessibility.md, 34-rendering-pipeline.md]
---

## Goal

Render deterministic, atmospheric precipitation and storm feedback behind `?flags=weather-precip` (`23-weather-atmosphere-water.md` Wave M3-C) in `@arcward/render` without modifying `packages/core` or interfering with `weather-terminator` (`#1106`). `WeatherPass` draws screen-anchored multi-layer parallax rain streaks, wind-swept snow crystals, or desert dust sheets occluded cleanly by reversed-Z scene depth, adds wet-surface ground darkening and storm-lit sheen on near terrain (`depth > 0`), and fires distant lightning sky pulses strictly bounded within WCAG 2.2 SC 2.3.1 (`<= 3 Hz`).

## Consumes

- `FrameContext`, `FRAME_UNIFORMS_WGSL`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingSpec`, `absS`, `floorMod` from `@arcward/core`.
- `createLightSample`, `lightAtInto` from `@arcward/light`.
- `HifiFrameContext` (`sharedColorPass`), `SCENE_COLOR_FORMAT` from `packages/render/src/frame/`.
- `composeWgsl`, `DEPTH_RECONSTRUCT_WGSL` from `packages/render/src/wgsl/`.
- Structural mirror of `WeatherSample` (`worldgen-weather` `#1269`) for optional external overrides while evaluating deterministic local rain/snow/dust, wind, wetness, and storm flash state directly from `(RingSpec, origin/view, timeS, lightAtInto)`.
- `analyzeRgbaFlashFrames` (`tools/bench/src/flash.ts`) to prove lightning flash envelopes satisfy WCAG 2.2 SC 2.3.1.

## Produces

- Auto-discovered `WeatherPass` (`packages/render/src/weather/pass.ts`, `export const flag = 'weather-precip'`, `order = PASS_ORDER.clouds + 20` = `330`).
- Pure CPU visual & WCAG flash-limiter solver (`packages/render/src/weather/model.ts`) with zero per-frame allocations and clean fast-path skip (`0` draw calls when clear / vacuum `airDensity < 0.007`).
- Fullscreen reversed-Z depth-aware shader (`packages/render/src/weather/weather.wgsl`) coalescing cleanly into `ctx.sharedColorPass` on M1.5 TBDR GPUs.
- Feature flag module (`apps/web/src/flags/weather-precip.ts`) enabling `?flags=weather-precip` with zero cost when off.

## Steps

1. Write unit tests (`packages/render/src/weather/weather.test.ts` and `apps/web/src/flags/weather-precip.test.ts`) verifying determinism, non-finite input guards, high-altitude (`> 5 * H`) fast-skip, WCAG 2.2 SC 2.3.1 (`<= 3 Hz` and bounded luminance delta via `analyzeRgbaFlashFrames`), pass lifecycle (`#initToken` async cancellation, `try/finally`, `destroy()`), and `measureBudget` CPU cost.
2. Implement `packages/render/src/weather/{types,model,weather.wgsl,pass}.ts` and `apps/web/src/flags/weather-precip.ts`.
3. Verify off-GPU (`biome`, `tools/check`, `turbo typecheck lint --affected`, Node suites, `@arcward/web build`) and verify headless Chromium WebGPU rendering (`src/weather/pass.browser.test.ts`) + real Apple Metal 3 frame timing (`<= 0.40 ms` hero GPU / `<= 0.20 ms` laptop GPU).

## Definition of done

- `node tools/check/src/cli.ts`, `@arcward/render` Node + Chromium WebGPU `pass.browser.test.ts`, and `apps/web` tests/build pass with `0` errors.
- Pass emits `0` draw calls when `?flags=weather-precip` is disabled or on clear/vacuum scenes (`airDensity < 0.007`).
- Lightning sky pulses pass WCAG 2.2 SC 2.3.1 (`analyzeRgbaFlashFrames` `passed === true`).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/src/weather-terminator/**`, or `packages/render/src/index.ts`.

## Needs a real GPU

Run hardware WebGPU checks on Apple Metal 3 (`pnpm bench` / `pass.browser.test.ts` + live `?flags=weather-precip` check on the preview URL):

- `WeatherPass` GPU duration `<= 0.40 ms` p95 hero (`2560x1440`) and `<= 0.20 ms` p95 laptop (`1920x1080`) with `0` console/page/WebGPU validation errors.
- Visual verification of rain streaks, snow gusts, dust sheets, wet-surface sheen, and WCAG-safe lightning pulse on preview URL behind `?flags=weather-precip`.

## Out of scope

- Terrain heightmap puddle accumulation geometry or GPU compute particle simulation with collision bounce (kept screen-anchored for `< 0.20–0.40 ms` budget).
- Precipitation AudioWorklet synthesis (`audio-weather`).
