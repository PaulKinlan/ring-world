# Session Log: Web Landing Beacons v2 — O'Neill Option B Glass-Bay Exclusion, Overflow-Safe Wrap, Prototype-Safe Bridge & Ref-Counted Mobile HUD

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-landing-beacons-v2-optionb-bridge-mobile`
- **Scope:** `apps/web/src/landing-beacons/{scanner.ts,render-bridge.ts,boot.ts,scanner.test.ts}`

## Summary of Changes

1. **O'Neill Option B Glass-Bay Exclusion & Overflow-Safe Wrapping (`apps/web/src/landing-beacons/scanner.ts`):**
   - Exported `LANDING_BEACON_OPTION_B_SEAM_MARGIN = 0.04`, `MAX_LANDING_BEACON_OPTION_B_PAIRS = 12`, `resolveLandingBeaconOptionBBandPairs()`, `isLandingBeaconSInOptionBWindow()`, `wrapLandingBeaconAbsS()`, and `safeLandingBeaconDeltaS()`.
   - Filtered O'Neill Option B glass window strips and seam margins out of `scanLandingPads()` (defaulting omitted/non-finite `bands` on `'oneill-banded-v1'` cylinders to `3` pairs, keeping explicit Option A `bands < 2` and open rings at `0`).
   - Replaced overflow-prone `absS(origin)` and `deltaPosS()` in `scanLandingPads()` and `classifyApproach()` with modular `TILE_BASE_M` wrapping that stays finite at `ts0 = 1e305` and on non-quantized cylinder circumferences.
   - Guarded non-function `elevationAt` in `scanLandingPads` and non-array `pads` in `toRenderBeacons`.

2. **Prototype-Safe MessagePort Bridge & Key Bounds (`apps/web/src/landing-beacons/render-bridge.ts`):**
   - Exported `LANDING_BEACONS_MAX_RING_KEY_CHARS = 256`.
   - Enforced `Object.hasOwn` strictly on plain structured-cloned `msg`, `data`, `item`, and `pos` objects (never on DOM `MessageEvent` wrappers) across `sanitizeLandingBeaconItem`, `onPortMessage`, and the worker scope `message` handler.
   - Rejected oversized `ringKey` values (`> 256`) and isolated `obs.error` inside `pushToTakers`.

3. **Ref-Counted Styles, 5-Selector Clean View, Mobile Tap Targets & Isolated Lifecycle (`apps/web/src/landing-beacons/boot.ts`):**
   - Exported `LANDING_BEACONS_STYLE_ID`, `LANDING_BEACONS_CSS`, and `isLandingBeaconsCleanViewActive()`.
   - Upgraded style injection to a `WeakMap<Document, number>` ref-counted `acquireStyle`/`releaseStyle` lifecycle.
   - Completed all 5 Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`) plus `body.aw-clean`/`.aw-clean` hotkey suppression.
   - Added `box-sizing: border-box`, `max-width: calc(100vw - 24px)`, `flex-wrap: wrap`, `overflow-wrap: anywhere`, `@media (max-width: 600px)` `min-height: 36px` mobile button targets, and `forced-color-adjust: auto` under `@media (forced-colors: active)`.
   - Wrapped `e.composedPath()`, `ringKey`, `sharedMainRingContext`, `readCurrentView`, `readLatestCraftTelemetry`, `obs.event`, `requestAnimationFrame`, `onRingChange`, and every teardown call in `stop()` inside `try/catch`.

4. **Regression Tests (`apps/web/src/landing-beacons/scanner.test.ts`):**
   - Added tests verifying Option B glass-bay exclusion (`0` pads in glass bay, only land-safe pads on land strip), `ts0 = 1e305` and non-quantized ring wrapping, prototype-safe bridge filtering and oversized `ringKey` rejection, throwing `composedPath()`, `body.aw-clean`/`.aw-clean` suppression, and mobile/forced-colors CSS contracts.

## Verification

- `./node_modules/.bin/biome check apps/web/src/landing-beacons`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/landing-beacons/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 8/8 PASS (`810 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.19 s`)**
