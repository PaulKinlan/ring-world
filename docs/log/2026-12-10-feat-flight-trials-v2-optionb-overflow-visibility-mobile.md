# 2026-12-10 — Flight Trials v2 Hardening (`apps/web/src/flight-trials/**`, Milestone #135)

**Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)  
**Branch:** `antigravity/feat-flight-trials-v2-optionb-overflow-visibility-mobile`

## What changed

Hardened `?flags=flight-trials` (`apps/web/src/flight-trials/**`) across O'Neill Option B gate placement, overflow-safe seam math, split-timer state & storage bounds, tab-visibility rAF resumption, SVG elevation memoization, and mobile/caption CSS:

1. **O'Neill Option B land-strip snapping & overflow-safe seam math (`apps/web/src/flight-trials/courses.ts`):**
   - Exported `MAX_FLIGHT_TRIALS_OPTION_B_PAIRS = 12`, `resolveFlightTrialsOptionBPairs`, `isFlightTrialsSFracOnOptionBWindow`, and `snapFlightTrialsSFracToLand`. `resolveCourseGates` now snaps all course gates (and start-gate teleports) onto solid Option B land strips on both explicit (`bands >= 2`, odd/even capped at `12`) and defaulted `oneill-banded-v1` cylinders (preserving open Ringworld and Option A `bands < 2` unchanged), and clamps gate altitude inside cylinder clearance (`<= radiusM * 0.88`).
   - Exported overflow-safe `wrapFlightTrialsAbsS` and `wrapFlightTrialsDeltaS` (`TILE_BASE_M`, canonical `deltaPosS` fast-path on normal coordinates, modular fallback on huge `ts0 = 1e305` / `s = 1e308`), eliminating `NaN` distance & bearing in `gateProgressAndBearing`.
2. **Stuck-timer fix & storage hardening (`apps/web/src/flight-trials/timer.ts`):**
   - Fixed `createTrialRunState` so non-finite `startedAtS` (`NaN` / `Infinity`) produces `{ active: false, startedAtS: null }` instead of `{ active: true, startedAtS: null }`.
   - Exported `MAX_FLIGHT_TRIALS_STORAGE_BYTES = 16_384` and enforced it before `JSON.parse` in `loadTrialRecords`, using `Object.hasOwn` for `bestTimeS`/`medal`/`splitsS` and prototype-free `Object.create(null)` in `saveTrialRecords`.
3. **Tab-visibility rAF resume, full Escape/Clean-View guards & fault isolation (`apps/web/src/flight-trials/boot.ts`):**
   - Wired `document.addEventListener('visibilitychange', ...)` (detached in `stop()`) so switching browser tabs during an active trial pauses rAF while hidden and resumes cleanly when visible instead of permanently freezing the timer.
   - Exported `shouldCloseFlightTrialsOnEscape` and upgraded `shouldIgnoreFlightTrialHotkey` / `isEditableTarget` with ARIA `textbox`/`searchbox`/`combobox` roles, `body.aw-clean`, IME `keyCode === 229`, `Shift+Escape`, and foreign `<dialog open>` / `[aria-modal="true"]` checks.
   - Reset active runs cleanly on `app.onRingChange`, and isolated `app.readCurrentView`/`readLiveView`, `app.sim.send`, and every teardown call in `stop()` with `try/catch`.
4. **Ref-counted head `<style>`, 60 Hz SVG memoization & mobile/caption CSS (`apps/web/src/flight-trials/ui.ts`):**
   - Replaced per-instance un-ID'd `<style>` tags with WeakMap ref-counted `FLIGHT_TRIALS_STYLE_ID = 'aw-flight-trials-style'`.
   - Memoized `renderElevationProfileSvg` on `(course.id, gates, run.nextGateIndex)` so steady-state 60 Hz rAF ticks perform zero SVG DOM rebuilds between gate crossings.
   - Added `box-sizing: border-box` on `.aw-trials-root`/`.aw-trials-chip`/`.aw-trials-drawer` (fixing a real `390.4px > 390px` horizontal overflow on mobile), `max-height: min(72dvh, 32rem)`, `overscroll-behavior: contain`, `overflow-wrap: anywhere`, `body.aw-clean .aw-trials-root`, moved `@media (max-width: 640px)` after `.aw-trials-btn` with `min-height: 36px` touch targets, added `:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-trials-drawer` height yield, and added `forced-color-adjust: auto` + `:disabled` `GrayText` in `@media (forced-colors: active)` (zero `!important`).
5. **Tests:**
   - Added v2 unit tests in `apps/web/src/flight-trials/flight-trials.test.ts` and real Chromium assertions (`body.aw-clean`, ref-counted style, `390×844` `0 px` horizontal overflow, `>= 36 px` touch targets, live audio-caption `max-height` yield) in `apps/web/src/flight-trials/flight-trials.browser.test.ts`.

## Verification

- `biome check apps/web/src/flight-trials/`: 6 files, 0 issues
- `node tools/check/src/cli.ts`: 17/17 PASS
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/flight-trials/ src/skeleton/bundle-diet.test.ts`): 2/2 files, 9/9 PASS (`1.13 s`)
- `@arcward/web` real Chromium (`--project chromium-isolated src/flight-trials/flight-trials.browser.test.ts`): 2/2 PASS (`17 ms`)
- `vite build` (`apps/web`): PASS (`2,177` modules, `1.22 s`)
