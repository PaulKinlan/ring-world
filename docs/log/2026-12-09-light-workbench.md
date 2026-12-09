# 2026-12-09 — `light-workbench` (issue #1723)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

Enhanced `packages/light/workbench/` cleanly (with zero edits to `packages/light/src/**`, `packages/core/**`, or `pnpm-lock.yaml`) to add full interactive exploration across all 5 ring classes, shadow-square eclipses, opposite-arch bounce irradiance, and artificial lighting controls:

- `packages/light/workbench/model.ts`: Pure deterministic workbench model computing:
  - `buildWorkbenchSpec()` supporting all 5 ring classes (`small`, `bishop`, `tuned`, `orbital`, `great`), shadow-square plate phase offset (`plates.phase` deg -> rad), artificial scheme/kind overrides (`preset | artificial | axis-line | track-sun`), and infrastructure condition.
  - `computeIrradianceBreakdown()` evaluating direct solar (`W/m²` scaled by `star.luminositySun`), sky diffuse, opposite-arch bounce reflected from `(sFrac + 0.5) mod 1` at identical simulation instant `timeS`, eclipse penumbra (`4 * sunVis * (1 - sunVis)`), and geometric arch factor.
  - `evaluateArtificialRingDiagnostics()`, `countArtificialSegments()`, and `jumpFractionForSpectacle()` (`dawn`, `noon`, `dusk`, `eclipse`).
- `packages/light/workbench/index.html` & `packages/light/workbench/main.ts`:
  - Quick all-5-ring preset button bar (`small`, `bishop`, `tuned`, `orbital`, `great`) synced bidirectionally with the `<select>` control.
  - Shadow-square phase offset slider (`-180°..+180°`) + `Reset phase` button + `Dawn` / `Noon` / `Dusk` / `Eclipse` quick jump buttons.
  - Artificial lamp toggle buttons (`Natural` / `Axis-line` / `Track-sun`), condition slider, interactive 24-segment spine fault/repair toggle grid (`Repair all` / `Clear repairs`), and live `repairedMask` wiring into `lightAtInto` & `lightUniforms`.
  - Dual-canvas view: full-day daylight strip + `sunVisible` / `skyLight` / `elevation` / `archBounce` / `WGSL mirror` plot, plus live circular ring cross-section & irradiance bar breakdown, plus numeric irradiance card grid (`Direct Star`, `Sky Diffuse`, `Arch Bounce`, `Total Surface`, `Penumbra`, `Opposite Arch`). Zero `innerHTML`.
- `packages/light/workbench/model.test.ts` & `packages/light/workbench/verify.mjs`: Node unit tests + Playwright Vite Chromium end-to-end verification across all 5 presets and interactive controls.

## Checks & measurements

- `pnpm biome check --write packages/light/workbench/`: `5` files checked, clean (`0` errors/warnings).
- `pnpm --filter @arcward/light typecheck`: passed cleanly (`tsc --noEmit`).
- `pnpm --filter @arcward/light test`: `6 passed (6)` files / `37 passed (37)` tests in `665 ms` (includes new `workbench/model.test.ts` `2` tests).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`.
- `pnpm turbo run typecheck lint --affected`: `10 successful, 10 total` across `6` packages.
- `(cd packages/light && node workbench/verify.mjs)`: `[light-workbench] PASS: 5/5 ring presets, shadow-square scrub, arch-bounce & artificial lamp verified (0 errors)` (`~1.1 s`).
