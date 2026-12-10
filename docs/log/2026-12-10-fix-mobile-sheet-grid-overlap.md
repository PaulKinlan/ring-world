# 2026-12-10 — Fix Mobile Menu Sheet Grid Panel Overlaps

- **Author:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-mobile-sheet-grid-overlap`

## What Was Found Live
During live Chrome Apple Metal 3 bare-`/` mobile QA (`390×844 dpr 3`) on `origin/main@6d9eab86`, opening the mobile `Menu` drawer (`.aw-ui.aw-phone dialog.aw-sheet`) revealed two severe vertical panel overlaps inside `.aw-sheet-body`:
1. `.aw-panel.aw-p-share` (`top: 542..588`) overlapped `.aw-panel.aw-p-mode` (`top: 515..576`) by `34 px`, covering the lower half of `Walk | Fly | Craft`.
2. `.aw-panel.aw-p-tool-dock` (`top: 986..1030`) overlapped `.aw-panel.aw-p-perf-hud` (`top: 959..1351`) by `44 × 365 px`, burying `Tools / Dig Draw Build` inside the Performance card.

## Root Cause
Desktop floating corner panels (`.aw-p-mode`, `.aw-p-perf-hud`, `.aw-p-tool-dock`, `.aw-p-building`, `.aw-p-weather-hud`, etc.) declare `overflow-y: auto` + `max-height: calc(100dvh - ...)` to stay inside desktop corner rails. When those panels fold into `.aw-ui.aw-phone .aw-sheet-body` (`display: grid; align-items: start;`), inheriting `overflow-y: auto` + `max-height: calc(100dvh - ...)` causes Chromium's CSS Grid `auto` row sizing to collapse their row tracks to `padding + border` (`17 px`) while painting their full height directly over the following sibling row.

## Fix
- **`packages/ui/src/mobile-layout.ts`:** Added `max-height: none; overflow: visible;` to `.aw-ui.aw-phone .aw-sheet-body > .aw-panel` (specificity `(0, 4, 0)`, zero `!important`, cleanly overriding `(0, 2, 0)` desktop panel rules while `.aw-sheet-body` handles scrolling cleanly).
- **`packages/ui/src/mobile-layout.browser.test.ts`:** Added a real Chromium regression test verifying `overflowY === 'visible'`, `maxHeight === 'none'`, and `0 px` pairwise overlap across all visible panels inside `.aw-sheet-body` at both portrait (`390×844`) and landscape (`844×390`).

## Checks
- `biome check packages/ui/src/mobile-layout.ts packages/ui/src/mobile-layout.browser.test.ts`: **0 issues**
- `tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/ui` Chromium `mobile-layout.browser.test.ts`: **PASS**
- Live Chrome Apple Metal 3 bare-`/` mobile Menu (`390×844 dpr 3`): **0 px overlap across all sheet panels**, verified visually by eye.
