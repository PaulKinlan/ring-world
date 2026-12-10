# Session Log: Web Scenic Tour v5 — Prototype-Key Crash Fix, Overflow-Safe `ts0` Wrap, Strict `http(s)` Share URL, 5th Clean View Selector & Mobile Tap-Target Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-scenic-tour-v5-tilebase-proto-url-mobile`
- **Scope (`5` files, strictly `apps/web/src/scenic-tour/**` + this new log):**
  - `apps/web/src/scenic-tour/routes.ts`
  - `apps/web/src/scenic-tour/boot.ts`
  - `apps/web/src/scenic-tour/scenic-tour.test.ts`
  - `apps/web/src/scenic-tour/scenic-tour.browser.test.ts`
  - `docs/log/2026-12-10-feat-web-scenic-tour-v5-tilebase-proto-url-mobile.md`

## What Changed & Real Bugs Fixed

1. **Prototype-Key Crash Fix, Overflow-Safe `ts0` Wrap & Strict `http(s)` Share URL (`apps/web/src/scenic-tour/routes.ts`):**
   - Guarded `GENERATOR_TOUR_PROFILES[normalized]` lookup in `getScenicGeneratorProfile` with `Object.hasOwn` (fixing `TypeError: profile.stops is not iterable` when `spec.generator` is `'toString'`, `'constructor'`, or `'__proto__'`).
   - Exported overflow-safe `wrapScenicAbsS(pos, circumferenceM)` using `TILE_BASE_M` (replacing raw `ts0 * TILE_BASE_M + s` and magic `64` literals) across `isScenicPosOnOptionBWindow`, `buildOneillRoute`, `computeScenicLegMetrics`, and `buildScenicTourShareUrl` so extreme `ts0 = 1e305` positions never overflow to `NaN`/`Infinity`.
   - Restricted `buildScenicTourShareUrl` strictly to `http:` / `https:` URLs (falling back to `https://arcward.app/r/` on `javascript:` / `data:` / `file:`), rejected protocol-relative `//` pathnames, and sanitized non-finite `s`/`u`/`alt` coordinates.

2. **5-Selector Clean View, Throwing View Isolation & Mobile Tap-Target Hardening (`apps/web/src/scenic-tour/boot.ts`):**
   - Added the 5th Clean View selector (`.aw-clean .aw-st-root`) in `SCENIC_TOUR_CSS` and `.aw-clean` detection in `isScenicCleanViewActive(doc)`.
   - Isolated throwing `app.readLiveView()` and `app.readCurrentView()` calls inside `readPlayerPos(app)`.
   - Added `box-sizing: border-box; overflow-wrap: anywhere;` on `.aw-st-sub` and `@media (max-width: 600px)` `min-height: 36px` mobile tap targets on `.aw-st-btn`, `.aw-st-pace-btn`, and `.aw-st-alt-btn` (zero `!important`, `@media (forced-colors: active)` last).

3. **Unit & Real Chromium Regression Coverage:**
   - Added Node tests (`scenic-tour.test.ts`) verifying prototype keys (`'toString'`, `'constructor'`, `'__proto__'`), extreme `ts0 = 1e305` wrapping & leg metrics, `javascript:` + `//evil.example` + non-finite share URL sanitization, 5th Clean View selector, and throwing `readLiveView`/`readCurrentView` isolation.
   - Added real Chromium `390×844` mobile layout test (`scenic-tour.browser.test.ts`) verifying `0 px` horizontal overflow, `>= 36 px` button tap height, and active caption yield (`bottom: 120px`).

## Verification

- `./node_modules/.bin/biome check apps/web/src/scenic-tour`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/scenic-tour/ src/skeleton/bundle-diet.test.ts`: **2/2 files, 13/13 PASS (`986 ms`)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/scenic-tour/scenic-tour.browser.test.ts`: **1/1 file, 4/4 PASS (`24 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,176` modules, `1.15 s`)**
