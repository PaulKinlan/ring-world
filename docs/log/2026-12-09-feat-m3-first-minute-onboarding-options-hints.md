# M3 Living Ring & O'Neill First-Minute Discovery Polish (`feat-m3-first-minute-onboarding-options-hints`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`, swarm role `ui-craft`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-m3-first-minute-onboarding-options-hints`

## What Was Done

Added crisp, non-cluttered, WCAG 2.2 AA and `@media (forced-colors: active)` compliant first-minute discovery hints across the bare `/` UI panels and onboarding / controls-guide surfaces pointing visitors directly to the **Options Drawer (`Alt+Shift+,`)**, **Open Ring / Closed Habitat / 3-Land 3-Window preset switching**, and **Sound & Captions** toggle:

1. **`packages/ui/src/panels/controls-hint/panel.ts` (`controls-hint/panel.{test,browser.test}.ts`):**
   - Updated desktop `FRESH_HINTS` (step 3 `survey`), desktop `SHARED_HINTS`, mobile `TOUCH_FRESH_HINTS` (step 3 `touch-survey`), and mobile `TOUCH_SHARED_HINTS` to surface `Alt+Shift+,` Options Drawer, `Open Ring / Closed Habitat / 3-Land 3-Window` presets, and `Sound & Captions` while preserving the compact 3-step fresh flow and mobile thumb wording.
   - Added pure-Node and Chromium regression assertions covering fresh and shared arrival wording.
2. **`packages/ui/src/panels/help/types.ts` & `packages/ui/src/panels/help/panel.ts` (`help/panel.{test,browser.test}.ts`):**
   - Added **Options Drawer (`Alt+Shift+,`)** and **Sound & Captions (`Alt+Shift+D`, `Alt+Shift+4`)** items to `HELP_CONTROL_SECTIONS` (`shortcuts`) and clarified **World Picker (`M`, `R`)** for **Open Ring, Closed Habitat & 3-Land 3-Window** cylinder presets.
   - Updated the `? Help` modal subtitle to point visitors to Open Ring / O'Neill habitat switching and `Alt+Shift+,` Options.
3. **`apps/web/src/controls-guide/bindings.ts` & `apps/web/src/controls-guide/boot.ts` (`controls-guide/controls-guide.{test,browser.test}.ts`):**
   - Added **Habitat Presets (Ring & Cylinder)** (`M · R · Alt+Shift+,`) under `World & O'Neill Habitats`, plus **Options Drawer** (`Alt+Shift+,`) and updated **Sound / Captions Toggle & HUD Peek** (`Alt+Shift+D · Alt+Shift+K`) under `Navigation & Tools`.
   - Added a compact single-line `.aw-cg-discovery-tip` inside the dialog header metadata with matching `@media (forced-colors: active)` (`CanvasText`) parity and verified `>= 4.5:1` WCAG AA contrast in Chromium.
4. **`apps/web/src/first-light/sequence.ts` (`first-light/first-light.test.ts`):**
   - Updated `formatFirstLightPrompt` completion text to remind players `Alt+Shift+,` opens Options (`habitats, Sound & Captions`).

## Verification

- `biome check --vcs-enabled=false` on all 13 modified `.ts` files: clean (`0` errors, `0` fixes).
- `tsc --noEmit` on `@arcward/ui` (`tsconfig.json`) and `@arcward/web` (`tsconfig.json`, `tsconfig.node.json`): exit `0`.
- `@arcward/ui` `vitest run --project node`: `57/57` files, `261/261` tests PASS.
- `@arcward/web` `vitest run --project node`: `216/216` files, `1228/1228` tests PASS.
- `--repeats 25` on modified node tests (`controls-hint/panel.test.ts` + `help/panel.test.ts` `2/2` `8/8`, `controls-guide/controls-guide.test.ts` + `first-light/first-light.test.ts` `2/2` `15/15`): PASS.
- Sequential `chromium-isolated --no-file-parallelism` browser suites (`5/5` files, `35/35` tests PASS): `controls-hint/panel.browser.test.ts` (`4/4`), `help/panel.browser.test.ts` (`1/1`), `layout-overlap.browser.test.ts` (`7/7`), `mobile-layout.browser.test.ts` (`22/22`), `controls-guide.browser.test.ts` (`1/1`).
- `node tools/check/src/cli.ts`: `17/17` repo checks PASS.
- `@arcward/tool-check` `vitest run`: `10/10` files, `68/68` tests PASS.
- `@arcward/web` Vite production build: PASS.
