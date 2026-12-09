# Session Log: Flight Thermal & Weather Radar (`?flags=thermal-radar`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/feat-flight-thermal-and-weather-radar` (`Refs #331, #736`)
- **Date:** 2026-12-09

## Summary

Implemented `?flags=thermal-radar` strictly inside new `apps/web/src/thermal-radar/*` and `apps/web/src/flags/thermal-radar.ts` (zero edits to existing files, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

- `apps/web/src/flags/thermal-radar.ts`: auto-discovered lazy `FeatureFlag` (`THERMAL_RADAR_FLAG = 'thermal-radar'`, OFF on bare `/`, zero pre-boot `configure()`, dynamic `import('../thermal-radar/boot.ts')`).
- `apps/web/src/thermal-radar/model.ts`: deterministic local pilot radar scope sampler (`0` banned `Math.*`/`Date`/`**`, using `@arcward/detmath`, `deltaPosS`, and `normalisePos` with `NaN`/extreme-`ts0` guards) combining `@arcward/sim` thermal columns & field evaluation (`collectThermalColumns` / `evaluateThermalField`), `@arcward/worldgen` weather/precipitation cells (`weatherInto` across a 5×5 scope grid), and `@arcward/light` shadow-square/terminator irradiance bands (`lightAtInto`, `dayFractionAt`) across `2 km / 8 km / 25 km` zoom rings.
- `apps/web/src/thermal-radar/canvas.ts`: circular Canvas 2D pilot radar scope rendering concentric range rings, terminator penumbra sweep bands, precipitation & dense cloud cells, thermal updraft column cores, nearest-thermal target bracket, spinward pip, and static sweep under `prefers-reduced-motion`.
- `apps/web/src/thermal-radar/ui.ts`: `#5106`-compliant safe-DOM collapsible HUD (`role="region"`, `aria-live="polite"`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `0` `innerHTML`, `0` `!important`, scoped `.aw-thermal-radar-hud[hidden]`/`0` `.aw-ui[hidden]`, clean `.aw-clean` hiding, and ref-counted `<style id="aw-thermal-radar-css">`).
- `apps/web/src/thermal-radar/boot.ts`: 10 Hz rAF loop (`attachThermalRadar`) skipping `?benchShot=1`, pausing when `document.hidden`, handling `Shift+T` with `#5106` keyboard guards (`isComposing`, `composedPath()[0]`, editable targets, `<dialog open>`, `[aria-modal="true"]:not([hidden])`, `.aw-clean`), `onRingChange`, `obs.event`, and idempotent `stop()`.
- `apps/web/src/thermal-radar/thermal-radar.test.ts`: deterministic sampler, Canvas 2D scope draw, range/orientation cycling, bare-`/` isolation, and `#5106` DOM/hotkey guard tests (`0` raw `performance.now()`).

## Verification

- `npx biome check apps/web/src/thermal-radar apps/web/src/flags/thermal-radar.ts docs/log/2026-12-09-feat-flight-thermal-and-weather-radar.md`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/thermal-radar`
- `pnpm --filter @arcward/web exec vitest run --project node`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
