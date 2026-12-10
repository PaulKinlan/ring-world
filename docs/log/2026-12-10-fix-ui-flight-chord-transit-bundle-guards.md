# 2026-12-10 — Harden `ui/{flight-overdrive,chord-arc,transit-ride}` travel HUD bundle (own-property/bounds/control-char guards, rounding boundaries, 5-selector Clean View, forced-colors meter fills & ref-counted styles)

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-flight-chord-transit-bundle-guards`

## What I did

Cohesive 3-panel travel/flight HUD hardening bundle (`packages/ui/src/panels/{flight-overdrive,chord-arc,transit-ride}/**`):

1. **`flight-overdrive/{types.ts,panel.ts,flight-overdrive.test.ts}`:**
   - Guarded `normalizeFlightOverdriveDetail()` against arrays (`!Array.isArray`) and prototype-inherited properties (`Object.hasOwn` via `own()`) across all 22 payload fields.
   - Fixed `formatSpeedLine()` rounding boundary (`999.6 m/s` -> `'1.00 km/s'` instead of `'1000 m/s'`).
   - Added `default:` fallback in `formatManeuverStatus()` so unrecognized runtime values never return `undefined`.
   - Hoisted `<style data-aw-style="flight-overdrive">` to `doc.head` with `WeakMap` ref-counting (dormant until active, released on `destroy()`, inline fallback if `doc.head` is absent).
   - Completed all 5 Clean View CSS selectors, added `100dvw` width clamp, added `forced-color-adjust: none` on `.aw-fo-fill` / `.aw-fo-combo-fill` in `@media (forced-colors: active)` (zero `!important`), isolated `addEventListener`/`removeEventListener`/`CustomEvent`, and cleared `data-*`/`aria-label` on `destroy()`.
2. **`chord-arc/{types.ts,panel.ts,chord-arc.test.ts}`:**
   - Fixed `formatChordDistance()` / `formatChordAltitude()` rounding boundaries (`999.6 m` -> `'1.0 km'`, `99_999.9 m` -> `'100 km'`).
   - Hardened direct `formatChordReadinessLine()` and `buildChordArcSvgPath()` with `!Array.isArray`, `Object.hasOwn`, and `MAX_CHORD_PREVIEW_POINTS` cap.
   - Completed all 5 Clean View selectors (`.aw-clean`), added `100dvw` max-width clamp, added `forced-color-adjust: none` on `.aw-ca-fill` in `@media (forced-colors: active)` (zero `!important`), upgraded to `WeakMap` ref-counted head style (`data-aw-style="chord-arc"`), and isolated event listener / `CustomEvent` calls.
3. **`transit-ride/{types.ts,svg.ts,panel.ts,transit-ride.test.ts}`:**
   - Fixed `formatTransitDistanceKm(0.9996)` -> `'1 km'` (instead of `'1,000 m'`).
   - Exported `MAX_TRANSIT_STATIONS = 256`, `MAX_TRANSIT_SEGMENT_STATES = 64`, `MAX_TRANSIT_LINE_IDS = 16`, `MAX_TRANSIT_TEXT_LEN = 128`, capped oversized station/line/segment arrays across both `types.ts` and `svg.ts`, and stripped C0/DEL/C1 control characters from text fields via zero-regex char-code loop.
   - Completed all 5 Clean View selectors (`.aw-clean`), added `100dvw` width clamps, upgraded `#aw-transit-ride-style` to `WeakMap` ref-counting (removing on last `destroy()`), and isolated `emitAction`, `exitPointerLock`, `releaseGameInput`, `addEventListener`, `removeEventListener`, and `CustomEvent` calls in `try/catch`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/flight-overdrive/ packages/ui/src/panels/chord-arc/ packages/ui/src/panels/transit-ride/` — **16 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node` — **57/57 files, 262/262 PASS (`756 ms`)**
- Real Chromium (`flight-overdrive`, `chord-arc`, `transit-ride` `.browser.test.ts`): **3/3 files, 10/10 PASS (`1.72 s`)**:
  - `flight-overdrive`: `0.285 ms / 60 updates` (budget `1.5 ms`)
  - `chord-arc`: dormant `0.00002 ms`, active `0.00680 ms` (budget `0.150 ms`)
  - `transit-ride`: dormant `0.00003 ms`, active `0.02277 ms` (budget `0.150 ms`)
