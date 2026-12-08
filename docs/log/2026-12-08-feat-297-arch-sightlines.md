# 2026-12-08 — Feature `#297`: Overhead Ring-Arch Landmark Callouts & Shadow-Square Sightlines (`?flags=arch-sightlines`)

- **Tool / model:** Antigravity (`auto`, worker `worldgen-terrain`)
- **Issue:** `#297` (*Gameplay & Visuals: Overhead Ring-Arch Landmark Callouts & Shadow-Square Sightlines*)
- **Branch:** `antigravity/feat-297-arch-sightlines` (off `origin/main@a9f5113`)

## What changed

All `7` files are strictly new (`0` edits to existing files, `0` `packages/core` edits, `0` hardcoded `ringClass` switches, `0` cost when `?flags=arch-sightlines` is off or `?benchShot=1` is set):

1. **`apps/web/src/flags/arch-sightlines.ts`**
   - Auto-discovered `FeatureFlag` (`?flags=arch-sightlines`) that exits immediately when `?benchShot=1` is set and dynamically imports `../arch-sightlines/boot.ts` otherwise.
2. **`apps/web/src/arch-sightlines/math.ts`**
   - Pure float64 ring-arch projection, gaze intersection, and shadow-square eclipse math reusing `@arcward/core`, `@arcward/detmath`, and `@arcward/light`:
     - `archLocalVector` matching `docs/design/01-physics-and-scale.md` (`elev = phi / 2`, `dist = 2R sin(phi / 2)`) with cancellation-free `2 sin²(phi / 2) - h / R` height term.
     - `projectDirection` matching `packages/render/src/frame/camera.ts`'s left-handed local camera basis (`+x = +s`, `+y = +u`, `+z = +h`).
     - `intersectArchCenterRay` matching `packages/render/src/sky/geometry.ts:intersectRing` to identify the exact arch sector, chord distance, signed spinward/antispin angle, and local light / `Shadow #k` state under the crosshair gaze ray (rejecting horizon and off-rim gaze).
     - `computeShadowEclipseStatus` & `collectShadowEdgesOnArch` matching `packages/light/src/squares.ts` exact star-disc first/last contact offsets (`squaresDuskDurationS`), stable 1-based physical `Shadow #k` plate indices, angular speed `°/h`, and live countdown to dusk/dawn transition on shadow-square rings (returning `null` / `0` cleanly on `orbital` and `artificial` rings).
     - Exact IAU AU (`149,597,870,700 m`) distance formatting, countdown formatting, `KeyO` input/modifier guard, `?benchShot=1` guard, and caller-owned typed-array vertical pill de-overlap (`resolveLabelOffsetY`).
3. **`apps/web/src/arch-sightlines/overlay.ts` & `apps/web/src/arch-sightlines/boot.ts`**
   - Renders onto a `pointer-events: none` Canvas2D overlay (`z-index: 5`, strictly below `.aw-ui` `z-index: 10`), using `ResizeObserver` (zero per-frame layout reflows), cached sector strings, and pre-allocated scratch buffers/typed arrays (zero steady-state frame allocations).
   - Projects subtle hairline arch ticks (`±45°`, `±90°`, `±135°`, `180°` Antipode) scaled to the projected rim-to-rim arch width, dashed amber shadow-square eclipse boundary sightlines highlighting the oncoming eclipse edge, and a compact bottom-center gaze + eclipse countdown capsule.
   - Toggles cleanly via `O` (`KeyO`, ignoring text inputs & modifier chords), hides cleanly under `.aw-ui.aw-clean` (`H` clean view) and `?benchShot=1`, and disposes listeners/rAF/canvas idempotently.
4. **`apps/web/src/arch-sightlines/math.test.ts` & `apps/web/src/arch-sightlines/overlay.browser.test.ts`**
   - Pure Node geometry/projection/gaze/shadow-square-transition/formatting tests across all 5 ring classes (`great`, `orbital`, `small`, `tuned`, `bishop`) plus Chromium Canvas2D mount, `O` toggle, `<input>` guard, `.aw-clean`, `?benchShot=1`, and idempotent teardown coverage.

## Verification & measurements

- `pnpm exec biome check apps/web/src/flags/arch-sightlines.ts apps/web/src/arch-sightlines/` — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` + `tsconfig.node.json`) — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web exec vitest run --project node` — **24/24 files, 162/162 tests PASS in `4.85 s`** (`src/arch-sightlines/math.test.ts` **6/6 PASS in `17 ms`**).
- `pnpm --filter @arcward/web build` — PASS (`321 ms`, lazy code-split chunk).
- `pnpm --filter @arcward/web exec vitest run src/arch-sightlines/overlay.browser.test.ts` (Chromium `chromium-isolated`) — **1/1 PASS in `30 ms` (`971 ms` total)**.
