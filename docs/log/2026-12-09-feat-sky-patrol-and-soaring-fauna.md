# Session Log: Sky Patrol & Soaring Ring-Sky Fauna (`?flags=sky-patrol`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/feat-sky-patrol-and-soaring-fauna` (`Refs #736`)
- **Date:** 2026-12-09

## Summary

Implemented `?flags=sky-patrol` strictly inside `apps/web/src/sky-patrol/*` and `apps/web/src/flags/sky-patrol.ts` (zero edits to `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

- `apps/web/src/flags/sky-patrol.ts`: auto-discovered lazy `FeatureFlag` (`SKY_PATROL_FLAG = 'sky-patrol'`, OFF on bare `/`, zero pre-boot `configure()`, dynamic `import('../sky-patrol/boot.ts')` inside `apply()`).
- `apps/web/src/sky-patrol/types.ts`: contracts, constants (`SKY_PATROL_EVENT`, `SKY_PATROL_TOGGLE_KEY = 'KeyY'`, `SKY_PATROL_MAX_FLYERS = 36`, `SKY_PATROL_HORIZON_M = 9_200`), and telemetry snapshot types.
- `apps/web/src/sky-patrol/simulation.ts`: deterministic great-ring soaring flocks (`Ring-Kite`, `Arch-Mantle`, `Sky-Leviathan`) integrating `@arcward/worldgen` `generateFaunaCatalog(spec)` + `@arcward/sim` `collectThermalColumns` / `evaluateThermalField`, distant Kzinti-inspired sky-patrol V-echelon glider flights (`Kzin-Wing`, `Rim-Scout`, `Spinward Cutter`, ...), and `@arcward/light` specular banked wing sun-glint calculation (`computeWingGlint`, damped under `reducedMotion`), seam-safe via `deltaPosS` and `normalisePos`, reusing `seenSectors`, `cachedGliders`, `scratchTraits`, and in-place `focused.isFocused = true`.
- `apps/web/src/sky-patrol/projection.ts`: zero-alloc per-flyer camera-basis projection (`SCRATCH_CENTER`, `SCRATCH_TIP`, `SCRATCH_WAKE`) matching `packages/render/src/frame/camera.ts`, banked wingtip roll orientation, trailing sun-glint arc wake, `Number.isFinite` guards (`wingSpanM`/`distanceM`/`glintStrength`/`bankRad`/`yawRad`), stale `out.trailVisible = false` invalid-input clear, and `-0`-safe bearing/distance/altitude formatting (`formatSkyAltitude(-0.1) === '0 m'`).
- `apps/web/src/sky-patrol/overlay.ts`: pre-allocated SVG aerial silhouette + sun-glint arc layer and `#5106`-compliant telemetry HUD (`role="region"`, `aria-live="polite"`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)` with zero `!important`, zero `innerHTML`, `.aw-clean` / `body:has(.aw-ui.aw-clean)` hiding, and ref-counted `<style id="aw-sky-patrol-css">`).
- `apps/web/src/sky-patrol/boot.ts`: `attachSkyPatrol` 20 Hz `requestAnimationFrame` driver pausing on `document.hidden`, skipping `?benchShot=1`, wiring `onRingChange`, `obs.event`, and `#5106`-guarded `Shift+Y` toggle (`isComposing`, `composedPath()`, editable controls, `<dialog open>`, `[aria-modal="true"]:not([hidden])`, `.aw-clean`, `.aw-ui.aw-clean`).
- `apps/web/src/sky-patrol/{simulation,projection,boot}.test.ts`: deterministic kinematics, seam-wrap / extreme `ts0`, `@arcward/sim` thermal integration, sun-glint / `reducedMotion`, `NaN`/stale-`trailVisible`/`-0` altitude projection guards, flag isolation, DOM HUD lifecycle, and `#5106` hotkey guard tests (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check apps/web/src/sky-patrol apps/web/src/flags/sky-patrol.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/sky-patrol`: PASS (`3/3` files, `10/10` tests, `707ms`)
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`131/131` files, `648/648` tests, `6.50s`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS (`669ms`)
