# 2026-12-10 — Harden `ui/{weather-hud,caves-hud,survival}` environment/survival HUD bundle (own-property guards, rounding boundaries, control-char sanitization, 5-selector Clean View, forced-colors fills & ref-counted style)

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-weather-caves-survival-bundle-guards`

## What I did

Cohesive 3-panel environment & survival HUD hardening bundle (`packages/ui/src/panels/{weather-hud,caves-hud,survival}/**`):

1. **`weather-hud/{types.ts,panel.ts,weather-hud.test.ts}`:**
   - Guarded `normalizeWeatherHudDetail`, `deriveStormSeverity`, `formatPressureReadout`, `formatWindReadout`, `formatStormProximity`, and `formatForecastBanner` against arrays and prototype-inherited properties (`Object.hasOwn` via `own()`); prevented `formatForecastBanner(null)` from throwing `TypeError`.
   - Stripped C0/DEL/C1 control characters from `forecastSummary` via zero-regex char-code loop and fixed `formatStormProximity` rounding boundary (`999.6 m` -> `'1.0 km'` instead of `'1000 m'`).
   - Completed 5th Clean View selector (`.aw-clean`), added `100dvw` width clamp, added `forced-color-adjust: none` on `.aw-wh-fill` in `@media (forced-colors: active)` (zero `!important`, keeping inline `<style>` inspected by `weather-hud.browser.test.ts:168`), isolated `emitAction` / `addEventListener` / `removeEventListener` / `CustomEvent`, and reset caches + `aria-label` on `destroy()`.
2. **`caves-hud/{types.ts,panel.ts,caves-hud.test.ts}`:**
   - Guarded `normalizeCavesHudDetail`, `deriveCaveHazard`, `formatCaveDepthReadout`, `formatShaftDistance`, and `formatChamberSummary` against arrays and prototype-inherited properties (`own()`).
   - Fixed `formatShaftDistance` rounding boundary (`999.6 m` -> `'1.0 km'` instead of `'1000 m'`).
   - Completed 5th Clean View selector (`.aw-clean`), added `100dvw` width clamp, added `forced-color-adjust: none` on `.aw-ch-fill` in `@media (forced-colors: active)` (zero `!important`, keeping inline `<style>` inspected by `caves-hud.browser.test.ts:161`), isolated `emitAction` / `addEventListener` / `removeEventListener` / `CustomEvent`, and reset caches + `aria-label` on `destroy()`.
3. **`survival/{types.ts,panel.ts,survival.test.ts}`:**
   - Guarded `normalizeSurvivalHudDetail` against prototype-inherited fields on both top-level detail and nested `hazards` objects (`own()`).
   - Exported `SURVIVAL_HUD_CSS`, completed all 5 Clean View selectors + `100dvw` width clamp, upgraded `#aw-survival-style` to `WeakMap` ref-counted head style (dormant = null, active = `#aw-survival-style`, removed cleanly on last `destroy()`), added `host.ownerDocument ?? document` fallback, isolated event listeners / `emitAction` / `CustomEvent`, and reset state caches on `destroy()`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/weather-hud/ packages/ui/src/panels/caves-hud/ packages/ui/src/panels/survival/` — **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node` — **58/58 files, 265/265 PASS (`853 ms`)**
- Real Chromium (`weather-hud`, `caves-hud`, `survival` `.browser.test.ts`): **3/3 files, 8/8 PASS (`2.24 s`)**:
  - `weather-hud`: `0.0047 ms/update` (budget `0.15 ms`)
  - `caves-hud`: `0.0043 ms/update` (budget `0.15 ms`)
  - `survival`: dormant `0.00003 ms`, active `0.00352 ms` (budget `0.150 ms`)
