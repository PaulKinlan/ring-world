# 2026-12-09: Weather Live Render Bridge (`Refs #1644`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-web-weather-live-render-bridge` (from `origin/main`)

## What Was Built

1. **`apps/web/src/weather/render-bridge.ts`**
   - Exported `attachWeatherRenderBridge(scope, baseHooks)` auto-discovered by `apps/web/src/workers/render-bridges.ts` (`import.meta.glob`), ZERO edits to `apps/web/src/workers/render.ts` or `packages/core`.
   - Validates incoming `MessagePort` handoffs (`isWeatherPortMessage` with `!Array.isArray` and `Object.hasOwn`), sanitizes and clamps `WeatherRenderSample` fields (`sanitizeWeatherSample`, rejecting prototype keys and preserving finite bounds or `+Infinity` distances), dedupes `bindPort`, isolates `onRing` / non-array `onPasses`, replays active ring samples across device recovery (`onPasses`), and clears stale samples on ring switches and disconnect (`clear`).

2. **`apps/web/src/weather/boot.ts` & `apps/web/src/flags/weather.ts`**
   - Added `configure(boot)` in `apps/web/src/flags/weather.ts` transferring a dedicated `MessageChannel` `port2` (`__arcwardWeatherPort`) to the render worker when `kind === 'render'` and passing `{ renderPort }` into `attachWeatherHud(app, { renderPort })`.
   - Updated `attachWeatherHud` (`apps/web/src/weather/boot.ts`) to accept `renderPort` / `renderSender` (plus fallback transfer when `app.render` exposes `postMessage`), push live `WeatherSample` snapshots inside `sampleNow()`, clear on ring changes (`initRingFor`), and clear/close the sender cleanly in `stop()`.

3. **Tests (`0` raw `performance.now()`, `0` `innerHTML`)**
   - `apps/web/src/weather/render-bridge.test.ts`: port message validation, `sanitizeWeatherSample` clamping/prototype checks, sample relay, device-recovery replay, ring switch isolation, duplicate `bindPort`, non-array `onPasses`, and `clear`.
   - `apps/web/src/weather/boot.test.ts` & `apps/web/src/flags/weather.test.ts`: end-to-end live `attachWeatherHud` -> `renderPort` -> `WeatherPass.setWeatherSample` relay + ring swap + `stop()` teardown, plus `weatherFlag.configure(boot)` port handoff.
