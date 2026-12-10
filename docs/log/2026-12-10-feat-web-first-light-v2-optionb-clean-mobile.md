# Session Log: Web First Light v2 — Option B Glass-Bay Exclusion, Overflow-Safe `ts0` Wrap, Zero-`!important` Ref-Counted CSS & Mobile Tap-Target Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-first-light-v2-optionb-clean-mobile`
- **Scope (`5` files, strictly `apps/web/src/first-light/**` + this new log):**
  - `apps/web/src/first-light/sequence.ts`
  - `apps/web/src/first-light/boot.ts`
  - `apps/web/src/first-light/first-light.test.ts`
  - `apps/web/src/first-light/first-light.browser.test.ts`
  - `docs/log/2026-12-10-feat-web-first-light-v2-optionb-clean-mobile.md`

## What Changed & Real Bugs Fixed

1. **Option B Glass-Bay Exclusion, Overflow-Safe `ts0` Wrap, `Object.hasOwn` Prototype Safety & Label Sanitization (`apps/web/src/first-light/sequence.ts`):**
   - Exported `FIRST_LIGHT_OPTION_B_SEAM_MARGIN = 0.04`, `MAX_FIRST_LIGHT_LABEL_LEN = 120`, `resolveFirstLightOptionBPairs` (handling even/odd/defaulted `oneill-banded-v1` -> `3`, Option A `bands < 2` / open `'rim'` -> `0`), overflow-safe `wrapFirstLightAbsS` (`TILE_BASE_M`), and `isFirstLightPosInOptionBWindow`.
   - Replaced raw `absS(pos)` in `pickFirstLightSpectacle` with overflow-safe `wrapFirstLightAbsS(pos, spec.circumferenceM)` and added `safeDeltaS` fallback across `pickFirstLightTarget` and `advanceFirstLightOnView` so extreme `ts0` values remain finite.
   - Excluded O'Neill Option B transparent glass-bay landmarks in `pickFirstLightTarget`, and guarded `LANDMARK_PRIORITY` & `FEATURE_KIND_LABEL` with `Object.hasOwn` so prototype keys (`toString`, `constructor`, `__proto__`) cannot leak functions or `NaN` ranks.
   - Added `sanitizeFirstLightLabel` stripping C0/C1/DEL control characters and bounding label length to `MAX_FIRST_LIGHT_LABEL_LEN` across `createFirstLightState`, `advanceFirstLightOnSurvey`, and `advanceFirstLightOnDiscovery`.

2. **Zero-`!important` 4-Selector Clean View, Ref-Counted `<style>` Cleanup & Mobile Layout/Tap-Target Hardening (`apps/web/src/first-light/boot.ts`):**
   - Removed `!important` from Clean View / `[hidden]` rules in `FIRST_LIGHT_CSS` and completed all 4 Clean View selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`).
   - Exported `FIRST_LIGHT_STYLE_ID = 'aw-first-light-style'` and replaced leak-prone `ensureStyle` with WeakMap ref-counted `acquireFirstLightStyle` / `releaseFirstLightStyle` so `stop()` removes `<style id="aw-first-light-style">` cleanly when the last controller stops.
   - Added `box-sizing: border-box` on `.aw-first-light`, `min-width: 0` on `.aw-fl-text` (preventing long text from pushing `.aw-fl-dismiss` off-screen), `@media (max-width: 640px)` safe-area-inset top clearance + `min-width: 36px; min-height: 36px;` mobile dismiss tap target, and hardened `@media (forced-colors: active)` with `forced-color-adjust: auto`, `background-color`, and `box-shadow: none`.

3. **Unit & Real Chromium Regression Coverage:**
   - Added Node tests (`first-light.test.ts`) verifying Option B band-pair normalization, glass-bay exclusion on `oneill-banded-v1`, extreme `ts0 = 1e305` finite wrapping & spectacle timing, control-char/length sanitization, zero `!important`, and ref-counted `<style>` teardown across multiple controllers.
   - Added real Chromium tests (`first-light.browser.test.ts`) verifying `body.aw-clean`, style removal on `stop()`, and `390×844` mobile viewport bounds + `>= 36px` dismiss tap target + `.aw-oneill-pill` yield (`top >= 143px`).

## Verification

- `./node_modules/.bin/biome check apps/web/src/first-light`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/first-light/ src/skeleton/bundle-diet.test.ts`: **2/2 files, 10/10 PASS (`1.50 s`, `advanceView = 0.11 µs/view` vs `100 µs` budget)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/first-light/first-light.browser.test.ts`: **1/1 file, 2/2 PASS (`37 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,175` modules, `1.67 s`)**
