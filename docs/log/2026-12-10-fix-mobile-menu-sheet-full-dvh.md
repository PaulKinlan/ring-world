# 2026-12-10: Fix mobile Menu modal sheet (`dialog.aw-sheet`) bottom truncation when toasts or audio captions are visible

**Tool / Model:** Antigravity (`gemini-4-neon`, `visual-qa`)
**Branch:** `antigravity/fix-mobile-menu-sheet-full-dvh`

## Problem caught live on real Chrome Apple Metal 3

While inspecting live `390×844` mobile screenshots on `origin/main@da92a0b8`, opening the phone `Menu` sheet while an active audio-caption pill or toast (`.aw-toast.aw-show`) was visible truncated `dialog.aw-sheet` from `844 px` down to `648 px` (`844 - 196 px`), chopping right through the `Quality` and `Privacy` cards and exposing `196 px` of the underlying 3D world and touch buttons beneath the modal sheet.

Root cause in `packages/ui/src/panels/mobile-menu/panel.ts:37–57`: `MOBILE_MENU_CSS` applied six desktop-drawer `max-height: calc(100dvh - 196px..328px)` yield rules to `.aw-ui.aw-phone dialog.aw-sheet` whenever `.aw-cap-pill`, `.aw-toast.aw-show`, or `.aw-oneill-pill` + `.aw-first-light` were visible. In landscape phone mode (`844×390`, `100dvh = 390 px`), `calc(100dvh - 328px)` shrank the entire Menu dialog to `62 px` (leaving `~1 px` of scrollable body under the `61 px` header).

Because `dialog.aw-sheet` opens via `showModal()` in the top layer above all canvas overlays (`height: 100dvh; max-height: 100dvh;` from `PHONE_CSS`), it must never yield vertical height to underlying canvas-layer toasts, captions, or banner pills.

## Fix

1. Removed the six misplaced `max-height: calc(100dvh - 196..328px)` rules on `.aw-ui.aw-phone dialog.aw-sheet` from `MOBILE_MENU_CSS` in `packages/ui/src/panels/mobile-menu/panel.ts`, keeping full `height: 100dvh; max-height: 100dvh;` from `PHONE_CSS`.
2. Updated the CSS invariant check in `packages/ui/src/panels/mobile-menu/panel.test.ts` to assert `height: 100dvh;` / `max-height: 100dvh;` and forbid `calc(100dvh - 196..328px)` truncation on `dialog.aw-sheet`.
3. Added real Chromium regression coverage in `packages/ui/src/panels/mobile-menu/panel.browser.test.ts` verifying `dialog.aw-sheet` covers the full viewport height in both portrait (`390×844`) and landscape (`844×390`) with concurrent `.aw-toast.aw-show`, two `.aw-cap-pill` elements, `.aw-oneill-pill`, and `.aw-first-light` present.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/mobile-menu/`
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`
- `node tools/check/src/cli.ts`
- `./node_modules/.bin/vitest run --root packages/ui --project node src/panels/mobile-menu/panel.test.ts`
- `./node_modules/.bin/vitest run --root packages/ui --project chromium src/panels/mobile-menu/panel.browser.test.ts src/mobile-layout.browser.test.ts src/a11y.browser.test.ts`
- `./node_modules/.bin/vite build apps/web`
- Live Chrome Apple Metal 3 visual verification on `390×844` and `844×390`.
