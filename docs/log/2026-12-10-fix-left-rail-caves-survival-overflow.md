# 2026-12-10 — Fix left-rail vertical overflow & interactive scrollability for Fly + Caves HUD + Survival + Pack + Building (`Refs #3346`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-left-rail-caves-survival-overflow`

## Problem (`#3346` Part 1)
During the live Chrome Apple Metal 3 (`1440×900`) audit of `?flags=underground-caves,caves-lighting,digging,building,survival`, expanding `Fly` alongside `TIME`, `Caves HUD`, `Exploration Vitals` (`Survival`), and `Pack` exceeded the desktop `.aw-bottom-left` height budget (`548 px` below `RING` + `controls-hint`), clipping `Exploration Vitals` / `Pack` inside `.aw-bottom-left` while `.aw-bottom-left` inherited `pointer-events: none` from `.aw-ui`, preventing users from grabbing or hovering the thin scrollbar track.

## Changes
- `packages/ui/src/style.ts`:
  - Enabled `pointer-events: auto` via `:where(.aw-ui .aw-bottom-left:has(> .aw-panel:not([hidden]):not(:empty)))` + visible subtle `scrollbar-color` on desktop `.aw-ui .aw-bottom-left`, while preserving `pointer-events: none` whenever all bottom-left panels are hidden/empty or under `.aw-ui.aw-locked` so the canvas stays clickable.
  - Added unnested `:has(> .aw-panel:not([hidden]):not(:empty) ~ ...)` 4+-panel dense-stack compaction (`gap: 5px`, `padding: 0.5em 0.78em`, `.aw-row + .aw-row { margin-top: 0.28em }`, `button` `min-height: max(24px, 1.85em)` meeting WCAG 2.2 AA 24px minimum target size) so `TIME + Fly + Caves HUD + Exploration Vitals + Pack` compact cleanly while taller 6+-panel stacks scroll interactively inside the viewport.
- `packages/ui/src/layout-overlap.browser.test.ts`:
  - Added a real `1440×900` Chromium regression test covering the full `TIME + Fly + Caves HUD + Survival + Pack + Building` stack, verifying `rowGap: 5px`, `overflowY: auto`, `pointerEvents: auto` (and `none` under `.aw-locked` or when all panels are hidden), zero collision with `.aw-top-left`, viewport containment (`<= 900`), and full scrollability to the bottom card.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check packages/ui/src/style.ts packages/ui/src/layout-overlap.browser.test.ts`: 0 issues
- `tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `@arcward/ui` Node Vitest (`src/style.test.ts`): 2/2 PASS (3 ms)
- `@arcward/ui` real Chromium `1440×900` (`src/layout-overlap.browser.test.ts`): 6/6 PASS (44 ms)
