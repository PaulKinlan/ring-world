# Log: #5290 — Portrait/landscape mobile safe-area insets, >=44 px coarse tap targets, and sheet Tab trap

- **Issue:** `#5290` (mobile portrait `390x844` & landscape `844x390` audit from `#13062`)
- **Branch:** `antigravity/fix-5290-mobile-ergonomics-and-tap-targets` (based on `origin/main` `603e11a06`)
- **Date:** 2026-12-12

## Problem

1. **Double safe-area inset & 28 px Fly slider (`packages/ui/src/panels/touch-controls/panel.ts`):**
   - `.aw-panel.aw-p-touch-controls` applied `margin-bottom: env(safe-area-inset-bottom, 0px)` and `margin-right: env(safe-area-inset-right, 0px)` inside `.aw-ui.aw-phone .aw-bottom-right` (which already applies `max(8px, env(safe-area-inset-*))`), doubling insets on notched landscape phones (`844x390`) and pushing `.aw-touch-speed` toward `.aw-phone-bottom`.
   - `.aw-p-touch-controls .aw-touch-speed input[type="range"]` had `min-height: 28px`, overriding `style.ts` below `>= 44 px`.
2. **Portrait rotate hint clipping, top-center notch margin, sheet left safe-area padding & missing Tab trap (`apps/web/src/mobile/shell.ts`, `packages/ui/src/mobile-layout.ts`, `packages/ui/src/panels/mobile-menu/panel.ts`):**
   - On `390x844` portrait (`214 px` middle gap), `.aw-mobile-hint` wrapped onto 3 lines (`~55 px`) and clipped against `max-height: 52px; overflow: hidden` with only `5 px` clearance before `.aw-phone-top`.
   - `.aw-phone-top` ignored `env(safe-area-inset-left/right)` and `.aw-menu-btn` width (~`96 px`), and `.aw-sheet-head` / `.aw-sheet-body` lacked `env(safe-area-inset-left, 0px)` on `100vw` sheets.
   - `dialog.aw-sheet` did not trap `Tab` / `Shift+Tab` focus via `handleDialogTabTrap`.
3. **Coarse-pointer tap targets `< 44x44 px` & safe-area modal clamping (`packages/ui/src/style.ts`, `panels/{help,options,tool-dock,share,audio-captions,survey-readout}/panel.ts`, `apps/web/src/skeleton/{bare-launchers,stale-chunk}.ts`):**
   - `@media (pointer: coarse)` baseline was `36 px` and higher-specificity panel selectors left buttons/inputs at `24–36 px` on touch screens (`.aw-bm-del` `26 px` wide, `.aw-cap-toggle`/`.aw-cap-mute` `24 px`, `.aw-mark-btn`/`.aw-repair-btn` `26 px`, `.aw-help-*` `32 px`, `.aw-opt-*`, `.aw-tooldock-*`, `.aw-bare-btn`, `.aw-stale-chunk-notice-*`).
   - `help`, `options`, `tool-dock`, and `stale-chunk` omitted `env(safe-area-inset-*)` clamping on `(pointer: coarse)` phones.

## Changes

- **`packages/ui/src/panels/touch-controls/panel.ts`:** Reset duplicate margins inside `.aw-ui.aw-phone .aw-panel.aw-p-touch-controls` and upgraded `.aw-touch-speed input[type="range"]` to `min-height: 44px` with `24x24` thumbs.
- **`packages/ui/src/mobile-layout.ts`, `packages/ui/src/panels/mobile-menu/panel.ts`, `apps/web/src/mobile/shell.ts`:** Widened portrait `.aw-mobile-hint` slot (`+50px` / `+98px`, `max-height: 60px`), shifted portrait `.aw-phone-top` down to `+ 66px`, added safe-area horizontal clamping on `.aw-phone-top`, `overscroll-behavior: contain`, `env(safe-area-inset-left, 0px)` on `.aw-sheet-head`/`.aw-sheet-body`, `min-height: 44px` across `.aw-sheet`, `.aw-phone-top`, and `.aw-phone-bottom` interactive controls, and wired `handleDialogTabTrap(e, sheet)` inside `dialog.aw-sheet`.
- **`packages/ui/src/style.ts` & panels (`help`, `options`, `tool-dock`, `share`, `audio-captions`, `survey-readout`) + `apps/web/src/skeleton/{bare-launchers,stale-chunk}.ts`:** Upgraded `@media (pointer: coarse)` controls to `>= 44x44 px` and clamped coarse-pointer modal/notice dimensions with `env(safe-area-inset-*)` while keeping fine-pointer desktop metrics unchanged.
- **Tests (`packages/ui/src/style.test.ts`, `mobile-layout.test.ts`, `touch-controls/panel.browser.test.ts`, `mobile-menu/panel.browser.test.ts`, `apps/web/src/mobile/integration.browser.test.ts`):** Added coarse tap-target assertions, safe-area rule checks, sheet `Tab`/`Shift+Tab` trap checks, and full `390x844` portrait phone CDP integration verification.

## Verification

- **Off-GPU Check (`55a41ca21`, before `origin/main` sync):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 55a41ca21 in 25 s` (`0` cached, `7/7` tasks: `19/19` repo checks `5.2 s`, `@arcward/ui` lint `294` files / `tsc` / Node `71` files `355` tests, `@arcward/web` lint `1358` files / `tsc` / `vite build` / Node `358` files `2183` tests in `15.36 s`).
- **Full Uncached Chromium Check (`f382c0cbb`, merged with `origin/main` `efc589e99`):** `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict` -> `pnpm check passed on f382c0cbb in 77 s` (`0` cached):
  - `repo checks`: `19/19` passed in `3.4 s`
  - `@arcward/ui`: lint `303` files, `tsc` pass, Node `72/72` (`358/358`, `662ms`), Chromium `57/57` (`320/320`, `4.44s`; `touch-controls/panel.browser.test.ts` `17/17`, `mobile-layout.browser.test.ts` `22/22`, `mobile-menu/panel.browser.test.ts` `3/3`)
  - `@arcward/web`: lint `1371` files, `tsc` pass, `vite build` pass, Node `360/360` (`2195/2195`, `10.55s`), `chromium-isolated` `126/126` (`426/426`, `36.92s`), `copy` `chromium` `22 passed | 1 skipped (23)` (`73 passed | 2 skipped (75)`, `15.94s`; `src/mobile/integration.browser.test.ts` `3/3` in `13.23s` verifying `390x844` portrait + `844x390` landscape coarse tap targets `>= 44x44 px`, `.aw-mobile-hint` non-clipping, thumb-zone cleanliness, and sheet `Tab` trap).
