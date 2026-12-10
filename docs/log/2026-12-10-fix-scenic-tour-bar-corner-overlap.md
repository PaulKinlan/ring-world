# 2026-12-10 — Keep Scenic Tour Bar Clear of Bottom-Corner Panels at 1440×900

- **Author:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-scenic-tour-bar-corner-overlap`

## What Was Found Live
During live Chrome Apple Metal 3 visual QA (`1440×900`, `origin/main@bc749499`) with `?flags=scenic-tour`, the single-row `.aw-st-bar` spanned `~960 px` at `bottom: 68px` (`max-width: calc(100vw - 24px)`), extending directly over both the bottom-left `TIME` panel and the bottom-right `PRIVACY` telemetry card (obscuring its `Turn off` button).

## Fix
- **`apps/web/src/scenic-tour/boot.ts`:** Added `box-sizing: border-box` on `.aw-st-bar` and a `@media (min-width: 981px) and (max-width: 1760px)` rule constraining `.aw-st-bar` to `max-width: max(320px, calc(100vw - 728px))` with `flex-wrap: wrap; justify-content: center; border-radius: 18px;` so it stays strictly inside the center corridor between `.aw-bottom-left` (`12..340px`) and `.aw-bottom-right` (`width 336px`) across `1280×720` and `1440×900` viewports, while ultrawide displays (`>= 1761px`) retain single-row pill layout and `<= 980px` keeps mobile wrapping.
- **`apps/web/src/scenic-tour/scenic-tour.browser.test.ts`:** Added a real Chromium `1440×900` regression test verifying `.aw-st-bar` stays strictly between realistic `TIME` (`328 px`) and `PRIVACY` (`336 px`) corner panels with `0 px` overlap.

## Checks
- `biome check apps/web/src/scenic-tour/`: **0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`scenic-tour.test.ts` + `bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`scenic-tour.browser.test.ts`): **PASS**
