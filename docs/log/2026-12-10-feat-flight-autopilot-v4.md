# 2026-12-10 — Flight Autopilot v4: M6 Orbital Climb Ascent, Passive Craft Flight-Envelope Bridge, 22-Generator Circuits & A11y/Clean-View Hardening

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-flight-autopilot-v4`
- **Issue Refs:** `Refs #331`, `Refs #2219`, `Refs #1411`

## What changed

Strictly inside `apps/web/src/flight-autopilot/**` (zero edits to `packages/core`, `apps/web/src/flags/flight-autopilot.ts`, `pnpm-lock.yaml`, or other modules):

1. **M6 `Orbital Climb (50 km)` Ascent Profile (`model.ts`, `boot.ts`):**
   - Added `'orbital-climb'` (`FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M = 50_000`) to `FLIGHT_AUTOPILOT_PRESETS` (7 presets total) and `startOrbitalClimb()` on `FlightAutopilotController`.
   - High-rate smooth ascent integration (`480 m/s` nominal, `160 m/s` under `prefers-reduced-motion: reduce`) with proportional deceleration flare, advancing through `aero-climb` -> `rcs-transition` -> `orbital-handoff` (`handoffReady: true` at `>= 96%` of `50 km` on open Ringworlds) while bypassing downward contour-follow pulls during ascent.
   - Strict O'Neill cylinder safety: on closed habitats (`ends === 'caps'`), altitude clamps strictly `<= Math.floor(0.85 * R)`, `handoffReady` stays `false`, phase transitions cleanly to `'cylinder-ceiling'` (`Axis Ceiling` guard), and Option B `stayOnLandStrip` corridor guard remains active for both even (`bands: 6`) and odd (`bands: 3`) `3L+3W` cylinders.
2. **Passive `arcward:craft-flight-envelope` Event Bridge (`model.ts`, `boot.ts`):**
   - Added `FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope'`, `sanitizeCraftEnvelopeSnapshot()`, and `formatCraftRegimeLabel()` matching `#3410`'s `CraftFlightEnvelopeDetail` contract with zero cross-branch import coupling.
   - Attached passively on `doc` + `win` with `WeakSet<Event>` deduplication, rendered inside the existing `<dialog>` (`.aw-fa-envelope`, hidden until Orbital Climb or craft envelope telemetry is active — zero new floating HUD pills, 0 px dock overlap), reset cleanly on `onRingChange`, and removed cleanly on `stop()`.
3. **22-Generator Scenic Circuit Profiles (`model.ts`):**
   - Added curated 4-stop profiles for `'sea-stacks-v1'` and `'limestone-cenotes-v1'` (`22` curated generators total, retaining the future-proof fallback for `23+`).
4. **Clean View, IME Escape & Forced-Colors Hardening (`boot.ts`):**
   - Added `body.aw-clean .aw-fa-host` alongside `html.aw-clean` / `body:has(.aw-ui.aw-clean)`.
   - Added `e.keyCode === 229` IME guard to capture-phase `Escape`.
   - Separated container (`Canvas`/`CanvasText`) from button (`ButtonFace`/`ButtonText`/`GrayText`/`Highlight`) rules in `@media (forced-colors: active)` with `:hover`/`:disabled`/`:focus-visible` specificity.
   - Hardened `releaseStyles(doc)` to guard against non-DOM EventTarget `doc` stubs and only decrement refcounts when styles were actually injected.

## Verification

- `./node_modules/.bin/biome check apps/web/src/flight-autopilot/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root apps/web src/flight-autopilot/flight-autopilot.test.ts src/skeleton/bundle-diet.test.ts`: 2/2 files, 15/15 PASS
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts`: 1/1 file, 3/3 PASS (real Chromium, 0 px bounding-box overlap verified)
- `./node_modules/.bin/vite build apps/web`: clean production build (cold-boot budget intact)
