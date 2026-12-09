# 2026-12-09 — `fix(ui/panels): harden presence, survey-readout, and mobile-menu a11y` (`#1923`)

- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft` worker, `0` Mac GPU held)
- **Branch:** `antigravity/fix-ui-presence-survey-mobile-a11y` (from `origin/main@c2abd818`)
- **Task:** `#1923` (completing modal/overlay pointer-lock, focus, `forced-colors`, `prefers-reduced-motion`, and ref-counted `<style>` parity across the remaining 3 `@arcward/ui` panels matching `#1630` & `#1748`)

## What changed

1. **`packages/ui/src/panels/mobile-menu/panel.ts`**:
   - Added `releaseControlsForDialog(api, doc)` (`api.exitPointerLock?.()` with `doc.exitPointerLock?.()` fallback + `api.releaseGameInput?.()`) in `openSheet()` before `sheet.showModal()` (with attribute fallback when `showModal` is absent).
   - Added `returnFocusEl` restoration in `onClosed()` (guarded by `!destroyed && !deactivating && active && canFocus(target)`).
   - Replaced `<style>` host append with ref-counted document-head stylesheet (`MOBILE_MENU_STYLE_ID = 'aw-mobile-menu-style'`, `acquireStyle`/`releaseStyle`), leaving `!api.mobileLayout` early-return 100% zero-DOM/zero-style, and made `destroy()` idempotent.
   - Expanded `MOBILE_MENU_CSS` with `:focus-visible`, full `.aw-sheet` `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` (`Canvas`, `CanvasText`, `ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`, `forced-color-adjust: auto`).
2. **`packages/ui/src/panels/presence/panel.ts`**:
   - Added `releaseControlsForOverlay(api, doc)` (`exitPointerLock` + `releaseGameInput`) when opening the Presence & Privacy popover or clicking a sky-arch beacon.
   - Added `returnCardFocusEl` + one-shot `suppressFocusSelect` restoration (`focusBeaconReturnTarget`) on clicking `Close` or pressing `Escape` inside `cardEl` so closing the card restores focus back onto the beacon button (or `toggleBtn`) instead of immediately re-opening on `focus` or dropping focus to `document.body`.
   - Kept dormant mounts 100% free of `<style>` injection (`acquireStyle` runs inside `ensureDom()` only once activated; ref-counted `PRESENCE_STYLE_ID = 'aw-presence-style'` released idempotently on `destroy()`), added `destroyed` guards to interactive handlers, and expanded `PRESENCE_CSS` (`:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `forced-color-adjust: auto` + `.aw-presence-toggle` / `.aw-presence-card button` in `@media (forced-colors: active)`).
3. **`packages/ui/src/panels/survey-readout/panel.ts`**:
   - Added `releaseControlsForOverlay(api, doc)` before focusing/selecting the clipboard-denied fallback `.aw-survey-link` `<input>`, plus `destroyed` guards on click/blur/keydown callbacks and SSR-safe `globalThis.location?.origin` fallback.
   - Switched `<style>` injection to lazy ref-counted document-head management (`SURVEY_READOUT_STYLE_ID = 'aw-survey-readout-style'`, acquired only once a survey renders, released idempotently on `destroy()`).
   - Expanded `SURVEY_READOUT_CSS` with `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and complete `@media (forced-colors: active)` (`ButtonFace`, `ButtonText`, `Canvas`, `CanvasText`, `Highlight`, `HighlightText`, `forced-color-adjust: auto`).
4. **Pure-Node tests (`packages/ui/src/panels/{mobile-menu,presence,survey-readout}/panel.test.ts`)**:
   - Verify `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` CSS rules, zero style injection while dormant/off/empty, ref-counted `<style>` sharing and idempotent teardown across multiple mounts, `exitPointerLock` / `releaseGameInput` invocation, focus restoration (`Close`/`Escape`/sheet close), and post-destroy guards.

## Checks (`0` Mac GPU held)

- `pnpm biome check --write packages/ui/src/panels/mobile-menu packages/ui/src/panels/presence packages/ui/src/panels/survey-readout`: `Checked 14 files in 37ms. No fixes applied.`
- `pnpm --filter @arcward/ui typecheck`: PASS (`tsc --noEmit -p tsconfig.json`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: **40/40 files (147/147 tests) passed** in `837ms` (including `mobile-menu/panel.test.ts` `2/2`, `presence/panel.test.ts` `2/2`, and `survey-readout/panel.test.ts` `2/2`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`749 modules transformed`, `✓ built in 1.19s`).
- Browser tests (`mobile-layout.browser.test.ts`, `presence.browser.test.ts`, `survey-readout/panel.browser.test.ts`) were not run locally to keep the Mac GPU lock free; left to CI (`render-test`) / `@verifier` sweep.
