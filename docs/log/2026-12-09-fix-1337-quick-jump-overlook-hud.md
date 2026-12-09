# 2026-12-09 — Fix `#1337`: Quick-jump & Next-overlook HUD Overlap with Bottom-Right Privacy Panel

**Agent / model:** `visual-qa` (`[antigravity gemini-4-neon]`)

## What happened
During live Chrome Apple Metal 3 visual QA of newly-landed M2/M3 feature flags (`?flags=postcard,quick-jump,next-overlook,scale-guide,ui-adaptive-scrim` and combined 16-flag runs at `1440×900 high`), both `Quick-jump (T)` (`apps/web/src/quick-jump/boot.ts`) and `Next overlook (G)` (`apps/web/src/overlooks/boot.ts`) rendered directly on top of the bottom-right `PRIVACY` telemetry card (covering the `Privacy` button) because both appended `position: fixed; right: 16px; bottom: 58px/16px` buttons straight to `document.body` instead of the UI shell's `.aw-area.aw-bottom-right` flex column. Both buttons also remained visible when Clean View (`H`) hid `.aw-ui`.

## Changes made
- `apps/web/src/quick-jump/boot.ts`:
  - When `.aw-area.aw-bottom-right` exists, mount the `Quick-jump (T)` button inside `.aw-area.aw-bottom-right` (inserted before `[data-panel="telemetry-notice"]` if present, else appended) using flex-column layout (`pointer-events: auto; flex: 0 0 auto; align-self: flex-end`) instead of `position: fixed`.
  - Lower `quick-jump-overlay` `z-index` from `15` to `9` (strictly below `.aw-ui`'s `z-index: 10`, matching `arch-sightlines` and `worldgen-notable-features`) when hosted inside `.aw-bottom-right` so `Cancel jump (Esc)` stays clickable while targeting is active.
  - Keep the `document.body` `position: fixed` fallback when `.aw-area.aw-bottom-right` is absent (headless unit tests).
- `apps/web/src/overlooks/boot.ts`:
  - Same `.aw-area.aw-bottom-right` mount before `[data-panel="telemetry-notice"]` with `document.body` fallback when absent.
- `apps/web/src/quick-jump/boot.browser.test.ts` & `apps/web/src/overlooks/boot.browser.test.ts`:
  - Added Chromium browser regression tests verifying mounting inside `.aw-area.aw-bottom-right` above `[data-panel="telemetry-notice"]`, zero bounding-box overlap, Clean View hiding when `.aw-ui` is hidden, and `elementFromPoint` hit-testing on `Cancel jump (Esc)` above the `z-index: 9` targeting overlay.

## Verification
- `node tools/check/src/cli.ts`
- `@arcward/web` `tsc --noEmit` & `biome check .`
- `@arcward/web` Node unit tests (`src/overlooks/boot.test.ts`, `src/quick-jump/target.test.ts`)
- `@arcward/web` Chromium isolated browser tests (`src/quick-jump/boot.browser.test.ts`, `src/overlooks/boot.browser.test.ts`)
- Real Chrome Apple Metal 3 screenshot verification (`?flags=postcard,quick-jump,next-overlook,scale-guide,ui-adaptive-scrim`) confirming zero overlap with the bottom-right `PRIVACY` card.
