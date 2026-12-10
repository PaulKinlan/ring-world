# 2026-12-10 — Fix `.aw-bottom-left` rail flex-shrink, compaction & pointer-events for non-`.aw-panel` docked tools

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-bottom-left-rail-non-panel-tools`
- **Files touched:**
  - `packages/ui/src/style.ts`
  - `packages/ui/src/layout-overlap.browser.test.ts`
  - `docs/log/2026-12-10-fix-bottom-left-rail-non-panel-tools.md`

## Problem

During the live Chrome Apple Metal 3 `1440×900` interactive bare-`/` audit (`#6017`), activating `Dig`, `Draw`, and `Build` together stacked `time`, `mode`, `world-markings`, `building`, fixed bottom-center `audio-captions`, and non-`.aw-panel` `<section class="aw-digging-hud">` inside `.aw-area.aw-bottom-left`. Probing computed styles in live Chrome exposed three CSS gaps in `packages/ui/src/style.ts`:

1. `.aw-ui .aw-bottom-left > .aw-panel { flex: 0 0 auto; }` (and compact landscape `.aw-ui .aw-area > .aw-panel`) left non-`.aw-panel` docked tools (`.aw-digging-hud`, `.aw-eco-hud`) at `flex-shrink: 1`, allowing them to be crushed vertically when the rail overflows its `max-height`.
2. `:where(.aw-ui .aw-bottom-left:has(> .aw-panel:not([hidden]):not(:empty)))` and the 4-card density compaction selector ignored non-`.aw-panel` direct children while falsely counting `position: fixed` `.aw-p-audio-captions` (meaning `.aw-bottom-left` stayed `pointer-events: auto` even when all in-flow bottom-left cards were hidden, and did not compact docked tool padding).
3. `.aw-bottom-left` lacked `overflow-x: hidden` and `scroll-padding-block: 6px` for clean vertical-only scrolling and keyboard focus scrolling.

## Fix

- Broadened `flex: 0 0 auto` (`> *`) and responsive `max-width: 100%` (`> *`) across `.aw-bottom-left` and `.aw-area` so every docked tool card preserves its natural height inside scrollable rails.
- Updated `.aw-bottom-left` `pointer-events: auto` and 4-card compaction `:has(...)` rules to match `> :not([hidden]):not(:empty):not(.aw-p-audio-captions)` and compact `> :not(.aw-p-audio-captions)` padding and `h2` spacing evenly.
- Added `overflow-x: hidden` and `scroll-padding-block: 6px` to `.aw-ui .aw-bottom-left`.
- Added a real Chromium `1440×900` regression test in `packages/ui/src/layout-overlap.browser.test.ts` covering the full `Dig + Draw + Build` stack alongside fixed `audio-captions`.
