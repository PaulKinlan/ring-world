# 2026-12-09 — Reusable Interactive Workbench Controllers for `EcologyPass` & `SurveyLensPass` (`#1970`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1970` (Refs `#1645`, `#1617`)
- **Branch:** `antigravity/feat-render-m3-m5-workbenches`

## Summary

Added reusable, Node-testable interactive WebGPU workbench controllers, preset catalogs, camera/orbit helpers, DOM/WebGPU mount harnesses, and comprehensive unit test suites for **`EcologyPass` (`?flags=ecology`, M3)** and **`SurveyLensPass` (`?flags=gear`, M5-C)** with zero edits to `packages/render/workbench/*.html`, `pass.ts`, `packages/core`, or `pnpm-lock.yaml`.

## Changes

- **`packages/render/src/ecology/workbench.ts`** & **`workbench.test.ts`**:
  - `ECOLOGY_WORKBENCH_PRESETS` (`lush-bloom`, `pollen-surge`, `twilight-spores`, `blight-stress`, `alpine-dormant`, `live-baseline`).
  - `createEcologyWorkbenchController`: pushes vitality/damage/pollen/moisture/altitude presets & sanitized partial overrides cleanly to `EcologyPass`, toggles `low`/`high` particle budgets (`72`/`128`), freezes pulse & damps drift under `reducedMotion`, evaluates live `computeEcologyBlendInto` diagnostics, supports bounded pitch/modulo-yaw camera orbit & monotonic `stepView`, formats HUD stats, and resets cleanly on `dispose()`.
  - `mountEcologyWorkbench`: standalone WebGPU preview (`SkyPass + TerrainPass + AtmospherePass + EcologyPass`) with pointer-drag canvas orbit, synthetic tile preload, and optional DOM control bindings.
- **`packages/render/src/survey-lens/workbench.ts`** & **`workbench.test.ts`**:
  - `SURVEY_LENS_WORKBENCH_PRESETS` (`standard-survey`, `long-range-recon`, `script-decoder`, `thermal-scanner`, `seam-wrap-test`, `visor-off`) + `buildSurveyLensMarkersForPreset`.
  - `createSurveyLensWorkbenchController`: switches optical visor modes (`standard`, `long-range`, `script-decoder`, `thermal-scanner`), sanitizes and clamps range `[10, 50_000] m`, contour step `[2, 200] m`, weights `[0, 2]`, vignette `[0, 1]`, and `<= MAX_SURVEY_RUIN_MARKERS` (`4`), exercises `s = 0` toroidal `deltaPosS` seam wrap via `packPreviewUniforms`, freezes scan sweep under `reducedMotion`, and steps camera/view cleanly.
  - `mountSurveyLensWorkbench`: standalone WebGPU preview + pointer-drag orbit + DOM bindings + clean `destroy()` teardown.

## Verification

- Verified below on final commit (`biome`, `@arcward/render lint` + `typecheck` + full Node test suite, `tools/check`, `@arcward/web build`).
