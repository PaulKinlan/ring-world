# 2026-12-09 — Interactive WebGPU workbench controllers & tests for `TerminatorWeatherPass` & `SkyLivingArtefactPass` (`#2008`)

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-trees`)
**Branch:** `antigravity/feat-render-terminator-artefact-workbenches` (based on `origin/main@ac81b9c8`)
**Closes:** `#2008`

## Summary

Implemented standalone, pure-Node importable interactive WebGPU workbench controllers and Node unit test suites for:

1. **`TerminatorWeatherPass` (`packages/render/src/weather-terminator/workbench.ts`, `workbench.test.ts`):**
   - `WEATHER_TERMINATOR_WORKBENCH_PRESETS` (`dawn-mist`, `dusk-gale`, `noon-clear`, `artificial-repaired`, `vacuum-skip`), `buildWeatherTerminatorPreset`, `parseWeatherTerminatorWorkbenchQuery`.
   - `WeatherTerminatorWorkbenchController` with pre-allocated scratch buffers (`#visualScratch`, `#uniformsScratch`), camera orbit/zoom/step guards, live & override mist/dew/gust controls, repaired artificial segment mask toggling, `onPasses` WebGPU recovery replay, `bindDomControls` with editable-target hotkey suppression + `textContent`-only HUD stats, and full listener/renderer cleanup on `destroy()`.
   - `mountWeatherTerminatorWorkbench` wiring `SkyPass` + optional `TerrainPass` + `AtmospherePass` + `TerminatorWeatherPass` + `Renderer` + obs telemetry hub (`hub.stop()` on teardown).

2. **`SkyLivingArtefactPass` (`packages/render/src/sky-living-artefact/workbench.ts`, `workbench.test.ts`):**
   - `SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS` (`wrecked-squares`, `failing-vents`, `fault-discharge`, `weathered-quiet`, `pristine-skip`), `buildSkyLivingArtefactPreset`, `parseSkyLivingArtefactWorkbenchQuery`.
   - `SkyLivingArtefactWorkbenchController` with pre-allocated `SignalPools` / `CameraFrustumBasis` scratch buffers, interactive `aimAtSignal('auto' | 'thruster' | 'vent' | 'beacon' | 'fault')`, ring condition override, WCAG envelope frequency reporting (`<= 0.25 Hz`), `onPasses` WebGPU recovery replay, `bindDomControls` with editable-target guard + `textContent`-only HUD stats, and complete listener/hub teardown.
   - `mountSkyLivingArtefactWorkbench` wiring `SkyPass` + `SkyLivingArtefactPass` + `Renderer` + obs telemetry hub.

## Boundary Compliance

- Strictly touched the 5 owned files (`packages/render/src/{weather-terminator,sky-living-artefact}/workbench{,.test}.ts`, `docs/log/2026-12-09-render-terminator-artefact-workbenches.md`).
- Zero edits to `packages/render/workbench/index.html`, `packages/render/workbench/*.html`, `pass.ts`, `packages/core`, or `pnpm-lock.yaml`.
- Zero `innerHTML` usage and zero raw `performance.now()` in `*.test.ts`.

## Verification (run after final code edit)

- `pnpm biome check --write ...` → `Checked 1 file in 8ms. No fixes applied.` (`@arcward/render:lint`: `471 files`, `@arcward/web:lint`: `349 files`)
- `pnpm turbo run typecheck lint --affected` → `4 successful, 4 total` (`@arcward/render` + `@arcward/web` in `1.232s`)
- `pnpm --filter @arcward/render exec vitest run --project node` → `Test Files 128 passed (128)`, `Tests 829 passed (829)` (`Duration 4.24s`; `src/weather-terminator/workbench.test.ts` `3/3` in `7ms`, `src/sky-living-artefact/workbench.test.ts` `3/3` in `5ms`)
- `node tools/check/src/cli.ts` → `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/web build` → `built in 1.91s`
