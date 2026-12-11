# 2026-12-11 — Colour-Blind Safe Palettes & Non-Colour Indicator Audit (`Refs #4857`)

- **Tool / Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/feat-4857-colorblind-indicators` (base: `origin/main` `8ae355f59`)
- **Design reference:** `docs/design/30-accessibility.md` (*"Colour-blind-safe palettes for the map, the atlas and all UI markers; nothing is shown by colour alone"*), following the `#4830` / `PR #4841` dig-reticle shape-redundancy pattern.

## Audit Findings & Fixes

1. **Shared CVD Simulator & Okabe-Ito Palette Module (`apps/web/src/a11y-settings/colorblind-palette.ts`, `0 B` bare `/` cold-boot impact):**
   - Implemented linear-sRGB Viénot/Machado colour-vision deficiency simulation (`deuteranopia`, `protanopia`, `tritanopia`, `achromatopsia`), Oklab perceptual distance, WCAG 2.2 contrast ratios, shared zero-`innerHTML` SVG marker geometry helpers (`circle`, `square`, `diamond`, `triangle`, `cross`), and `auditPaletteColorblindSafety()`.
2. **Ring Mini-Map Tactical Pins & Orbital Zones (`apps/web/src/ring-minimap/diagram.ts`):**
   - **Before:** All 4 tactical pin kinds (`shelter`, `beacon`, `fauna`, `transit`) and the player dot were identical `<circle>` elements; `fauna` (`#fb7185`) vs `transit` (`#34d399`) collapsed to Oklab ΔE **`0.0516`** under deuteranopia. Day / Terminator / Night arcs all used solid `stroke-width: 6`.
   - **After:** Assigned 4 distinct SVG geometries (`square` shelter `#f0e442`, `diamond` beacon `#56b4e9`, `triangle` fauna `#e69f00`, `cross` transit `#cc79a7` — distinct from the circular explorer dot), raising `fauna` vs `transit` deuteranopia Oklab ΔE from **`0.0516 -> 0.1989` (`3.85×`)**, and differentiated Day (`6.5 px` solid), Terminator (`6 px` dashed `4 2.5`), and Night (`4.5 px` solid) orbital arcs.
3. **Ring Atlas Strip Map Markers & Legend (`apps/web/src/ring-atlas/boot.ts`):**
   - **Before:** Strip landmarks (`#a7f3d0`), notable landmarks (`#f472b6`), explorer, and selected target were all `<circle>` elements.
   - **After:** Assigned 4 distinct SVG shapes + Okabe-Ito palette (`square` `#56b4e9` strip landmark, `triangle` `#e69f00` notable landmark, `circle` `#0072b2` with `#f8fafc` stroke explorer, `diamond` `#f0e442` selected target) with `<title>` tooltips, raising landmark deuteranopia Oklab ΔE from **`0.1776 -> 0.2712` (`+53%`)**, and added diagonal hatch + dashed border to `.aw-atlas-swatch--window`.
4. **Weather Severity Badge (`apps/web/src/weather/profiles.ts`):**
   - **Before:** Classic red/amber/green text (`#7ef2a6` calm / `#ffd07b` watch / `#ff9f9f` warning) with zero shape or border differentiation (`calm` vs `watch` deuteranopia Oklab ΔE **`0.0626`**, achromatopsia **`0.0123`**).
   - **After:** Upgraded to sky-blue `●` solid pill (`#7dd3fc`), yellow `▲` dashed pill (`#f0e442`), and vermilion `◆` double-bordered pill (`#ff9666`) via CSS `::before` + `forced-colors: active` borders, raising `calm` vs `watch` deuteranopia Oklab ΔE from **`0.0626 -> 0.2749` (`4.39×`)** and protanopia from **`0.0673 -> 0.2431` (`3.61×`)**.
5. **Waypoints Compass & Drawer (`apps/web/src/waypoints/ui.ts`):**
   - Added distinct dashed (`pin`) vs solid (`landmark`) vs bold 2 px (`locked`) borders plus `▶ ` CSS prefix on locked drawer rows so compass & drawer targets never rely on colour alone.

## Verification

- **Cold-boot impact (`#4765`):** `colorblind-palette.ts` is imported strictly by lazy panel modules (`ring-minimap`, `ring-atlas`) and tests (`0` references across `main.ts`, `app.ts`, `skeleton/wire.ts`, `flags/*.ts`).
- **Targeted 5× repeat Node tests:** `colorblind-palette.test.ts`, `ring-minimap.test.ts`, `ring-atlas.test.ts`, `waypoints.test.ts` — **`4/4` files / `33/33` tests × 5 repeats PASS (`903 ms`)**.
- **Off-GPU workspace check (`pnpm check --browser=none --no-shared-browser`):** **`pnpm check passed on dd9c74ad7 in 34 s`** (`0` cached: `19/19` repo checks; `@arcward/web` `lint` `1,152` files, `typecheck`, `build`, `test:node` **`313/313` files / `1,826/1,826` tests**).
- **Full uncached `[chromium-slot]` workspace + Chromium check (`pnpm check` on `c09b2cdab`, merged onto `origin/main` `bc750d2a8`, `0` cached across all tasks):** **`pnpm check passed on c09b2cdab in 291 s`**:
  - `19/19` repo checks (`39.2 s`)
  - `@arcward/web`: `lint` `1,192` files (`3 s`), `typecheck` PASS, `build` (`13.92 s`), `test:node` **`322/322` files / `1,892/1,892` tests (`62.72 s`)**
  - `@arcward/web:test:browser` (`0` cached): `chromium-isolated` **`109 passed (109)` files / `328 passed (328)` tests (`87.40 s`)** — including updated `ring-atlas.browser.test.ts` (`156 ms`), `ring-minimap.browser.test.ts` (`59 ms`), and `weather-hud.browser.test.ts` (`469 ms`) — plus `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests (`50.47 s`)**
