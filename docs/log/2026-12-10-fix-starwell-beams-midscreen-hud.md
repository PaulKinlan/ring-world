# 2026-12-10 — Fix M5 Underground Caves Visual Defect: Move `.aw-sw-hud` (`?flags=starwell-beams`) Off Dead-Center `top: 280px` to Clean Top-Center HUD Slot

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-starwell-beams-midscreen-hud`

## Problem
Caught by eye during the live Chrome Apple Metal 3 M5 Underground Caves showcase audit (`/r/amber-hollow?flags=underground-caves,caves-lighting,starwell-beams,survival&t=0.38`, `1440×900 high`, `03-m5-underground-caves-starwells.png`):
- `.aw-sw-hud` (`Starwell: 8 shafts (SKYLIGHT) | Starwell Beams ON (Alt+Shift+W)`) had hardcoded `top: 280px; left: 50%;`, causing the pill to float directly across the middle of the camera viewport over the trees/crosshair instead of docking cleanly along the top HUD edge.

## Changes
1. **`apps/web/src/starwell-beams/boot.ts`**:
   - Exported `STARWELL_BEAMS_CSS`, moved `.aw-sw-hud` from mid-screen `top: 280px` to `top: 60px` (`z-index: 12`), and added equal-specificity `:where(body:has(...))` progressive top-center yields (`108px -> 152px -> 196px -> 240px`) below `.aw-oneill-pill`, `.aw-first-light`, `.aw-sd-host`, and `.aw-se-root`.
   - Matched `:hover` and `:focus-visible` button specificity inside `@media (forced-colors: active)` (`0` `pr-quality-guards` issues).
2. **`apps/web/src/starwell-beams/starwell-beams.browser.test.ts`**:
   - Added real Chromium `1440×900` browser test pinning `top: 60px` (never `280px`), `0 px` bounding-box overlap across 1/2/3/4 stacked top-center pills, Clean View hiding, `Alt+Shift+W` toggle, and `stop()` DOM cleanup.

## Verification
- `biome check apps/web/src/starwell-beams/`: PASS (`0` issues)
- `tsc --noEmit` (`apps/web` browser & node): PASS (`0` errors)
- `node tools/check/src/cli.ts`: `0` violations in `apps/web/src/starwell-beams/` (`pr-quality-guards` clean)
- `@arcward/web` Node Vitest (`src/starwell-beams/`, `bundle-diet`): PASS
- `@arcward/web` real Chromium (`src/starwell-beams/starwell-beams.browser.test.ts`, `1440×900`): PASS
