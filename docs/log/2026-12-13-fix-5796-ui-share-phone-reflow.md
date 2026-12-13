# 2026-12-13 — Fix #5796: Reflow Share Toolbar & Saved Vistas Inside Phone Menu

## Issue

- Closes `#5796` (`ui/share: Saved Vistas and sharing controls spill out of the phone menu at large text sizes`).

## Root Cause

1. `.aw-p-share .aw-share-bar` used `display: inline-flex` without `flex-wrap`, and `.aw-panel.aw-p-share` inside `.aw-ui.aw-phone .aw-sheet-body` inherited `padding: 0; border-radius: 999px` and default CSS Grid `min-width: auto`. At `390×844` `scale=2` and landscape `844×390` `100%` (2-column `~303 px` grid), the unwrapping toolbar expanded past the card and forced horizontal scrolling in `.aw-sheet-body`.
2. `@media (max-width: 560px)` hid `.aw-share-compact-label` (`Photo`, `Live`) even inside the phone menu sheet where multi-row wrapping has room to display all four labelled actions.
3. In Saved Vistas (`css.ts`), `.aw-bm-head`, `.aw-bm-export`, and `.aw-bm-form` did not wrap (`flex-wrap: wrap`), `.aw-bm-drawer` kept desktop `min(21em, calc(100dvw - 44px))` sizing inside `.aw-sheet-body`, and export/save/jump buttons lacked explicit `>= 44 px` minimum dimensions in coarse/phone layouts.

## Changes

1. **`packages/ui/src/panels/share/trigger-style.ts` & `packages/ui/src/panels/share/css.ts`:**
   - Added `flex-wrap: wrap; max-width: 100%` to `.aw-p-share .aw-share-bar` while keeping the wide desktop `1440×900` single-row pill layout (`padding: 0; border-radius: 999px`) unchanged.
   - Added identical phone-sheet rules in both cold-boot (`trigger-style.ts`) and hydrated (`css.ts`) stylesheets so `.aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share` uses `min-width: 0; width: 100%; max-width: 100%; box-sizing: border-box; border-radius: var(--aw-radius)`, hides `.aw-share-sep`, wraps `.aw-share-bar` with `>= 44×44 px` `.aw-share-btn` chips, and keeps all four action labels (`Share`, `Photo`, `Live`, `Saved`) visible (`display: inline`).
   - Allowed `.aw-bm-head`, `.aw-bm-export`, and `.aw-bm-form` to wrap (`flex: 1 1 8em; min-width: 0` on `.aw-bm-note`), sized `.aw-bm-drawer` to `width: 100%; max-width: 100%` inside `.aw-sheet-body`, enforced `>= 44×44 px` touch targets across Saved Vistas controls in `.aw-phone` and `@media (pointer: coarse)`, and matched selector specificity inside `@media (forced-colors: active)`.
2. **`packages/ui/src/panels/share/panel.browser.test.ts`:**
   - Added wide-desktop single-row assertion on the 4 toolbar buttons.
   - Added phone menu regression test exercising real `mobile-menu` `dialog.aw-sheet` at `390×844` `scale=2` and `844×390` `scale=1` across initial (cold-boot) collapsed state, hydrated expanded Saved Vistas with `"Saved (1)"` bookmark & export/save controls, and collapsed `"Saved (1)"` state — verifying `0 px` horizontal overflow (`scrollWidth <= clientWidth + 1`), all four actions labelled, and `>= 44×44 px` touch targets.

## Verification

- Off-GPU checks (`pnpm check --strict --browser=none`) and real Chromium browser tests (`pnpm check --strict` with `[chromium-slot]`) recorded on PR comments.
