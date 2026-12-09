# 2026-12-09 — Fix `#3160`: `audio-compass` & `scenic-tour` forced-colors, 20-generator parity, Escape guards, and neutral Arcward terminology

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/fix-3160-audio-compass-scenic-tour`
- **Issue:** Closes `#3160` (`#3102` `apps/web/src/audio-compass/*` & `#3109` `apps/web/src/scenic-tour/*`)

## What Changed

1. **`apps/web/src/audio-compass/{boot,radar,synth,audio-compass.test,audio-compass.browser.test}.ts`:**
   - **Forced Colors Mode (`boot.ts`):** Split non-button containers (`.aw-ac-drawer`, `.aw-ac-habitat`, `.aw-ac-badge*`, `.aw-ac-cue` -> `Canvas`/`CanvasText`) from interactive `<button>` controls (`.aw-ac-pill`, `.aw-ac-btn`, `.aw-ac-filter-btn` + `(0,2,0)` `:hover`/`:focus-visible` -> `ButtonFace`/`ButtonText`), preserved `(0,3,0)` active/primary `:hover` (`Highlight`/`HighlightText`), and added `(0,2,0)` `:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }`.
   - **20-Generator Parity & Neutral Copy (`radar.ts`, `synth.ts`):** Added `'badlands-hoodoos-v1'` (`Badlands Hoodoo Wind`, arid basin nature cue) and `'glacial-lagoons-v1'` (`Glacial Lagoon & Icebergs`, glacial ice-shelf nature cue) matching all `20` registered generators in `@arcward/worldgen`, and updated `'ring-v1'` + default fallback copy to `'Open Ring Temperate'` with neutral Arcward terminology in comments.
   - **Tests (`audio-compass.test.ts`, `audio-compass.browser.test.ts`):** Verified all `20` live `listWorldGenerators()` IDs against `resolveAudioCompassSoundscapeClass`, added nature-cue checks for both new generators, and added a Chromium CSSOM assertion verifying `@media (forced-colors: active)` `:hover`, `:focus-visible`, `ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`, and `CanvasText`.
2. **`apps/web/src/scenic-tour/{boot,routes,scenic-tour.test,scenic-tour.browser.test}.ts`:**
   - **Forced Colors Mode (`boot.ts`):** Split non-button containers (`.aw-st-bar`, `.aw-st-pace`, `.aw-st-alt`, `.aw-st-sub`, `.aw-st-label` -> `Canvas`/`CanvasText`) from interactive `<button>` controls (`.aw-st-pill`, `.aw-st-btn`, `.aw-st-copy-btn`, `.aw-st-pace-btn`, `.aw-st-alt-btn` + `(0,2,0)` `:hover`/`:focus-visible` -> `ButtonFace`/`ButtonText`), added `(0,3,0)` `[aria-pressed="true"]:hover` (`Highlight`/`HighlightText`), `:disabled` (`GrayText`), and `:focus-visible` (`outline: 2px solid Highlight`).
   - **Capture-Phase `Escape` & Clean View (`boot.ts`):** Replaced inline Escape checks with shared `shouldHandlePanelEscape(e, doc)` and `isCleanViewActive(doc)` from `../keyboard-guards.ts` (blocking IME `229`, modifier keys, `doc.activeElement` text controls, modal dialogs, and `html.aw-clean`/`.aw-ui.aw-clean`), and guarded `pill?.focus?.()` behind `!isCleanViewActive(doc)`.
   - **20-Generator Parity & Neutral Copy (`routes.ts`):** Added 5-stop curated tour profiles for `'badlands-hoodoos-v1'` (`Badlands Hoodoos & Slot-Canyon Tour`) and `'glacial-lagoons-v1'` (`Glacial Lagoons & Calving Ice Tour`) so `SCENIC_TOUR_CURATED_GENERATORS.length === 20`, and replaced all user-visible legacy ring titles/subtitles and comments with neutral Open Ring / overhead arch copy.
   - **Tests (`scenic-tour.test.ts`, `scenic-tour.browser.test.ts`):** Asserted all `20` live generators in `SCENIC_TOUR_CURATED_GENERATORS`, spot-checked `'badlands-hoodoos-v1'`, `'glacial-lagoons-v1'`, and `'Open Ring Scenic Flyover'`, and added Chromium CSSOM assertions for `@media (forced-colors: active)` plus Clean View capture-phase `Escape` suppression.

## Verification

- `pnpm exec biome check apps/web/src/audio-compass/ apps/web/src/scenic-tour/`: **PASS** (`10/10` files, `0` fixes)
- `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS** (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-compass/audio-compass.test.ts src/scenic-tour/scenic-tour.test.ts`: **PASS** (`2/2` files, `13/13` tests)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/audio-compass/audio-compass.browser.test.ts src/scenic-tour/scenic-tour.browser.test.ts`: **PASS** (`2/2` files, `3/3` tests in `2.06s`)
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks)
- `pnpm --filter @arcward/web build`: **PASS** (`1,826` modules)
