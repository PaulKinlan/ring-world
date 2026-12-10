# 2026-12-10 — Fix `living-explore` Right-Rail Collision: Reserve `Tools /` (`.aw-p-tool-dock`) & `Cruise | Lock` (`.aw-iv2-pill`) Heights in `.aw-panel.aw-p-perf-hud` `max-height`

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-perf-hud-right-rail-overlap`

## Problem
Caught by eye during the live Chrome Apple Metal 3 showcase audit (`/?flags=living-explore&t=0.38`, `1440×900 high`, `06-living-explore-v6-59-spectacles.png`):
- `.aw-panel.aw-p-perf-hud`'s `max-height` formula subtracted `--aw-rh-craft`, `--aw-rh-atlas`, `--aw-rh-privacy`, and `--aw-rh-presence`, but omitted `.aw-p-tool-dock` (`Tools /`, mounted above `PERFORMANCE` in `.aw-top-right`) and `.aw-iv2-pill` (`Cruise (V) | Lock (L)`, mounted in `.aw-bottom-right` between `Atlas 0 J` and `PRIVACY`).
- With GPU pass timings expanded in `living-explore`, the `PERFORMANCE` panel overflowed ~100 px downward underneath `Atlas 0 J`, colliding directly with the Atlas pill and obscuring GPU pass timings (`atmo-hifi` / `atmosph...`).

## Changes
1. **`packages/ui/src/style.ts`**:
   - Added `--aw-rh-tool-dock: 0px` (`48px` when `.aw-p-tool-dock:not([hidden])` is visible) and `--aw-rh-iv2: 0px` (`54px` when `.aw-iv2-pill:not([hidden])` is visible), and subtracted both from `.aw-panel.aw-p-perf-hud`'s `max-height`.
2. **`packages/ui/src/layout-overlap.browser.test.ts`**:
   - Added a real Chromium `1440×900` regression test mounting `.aw-p-tool-dock`, expanded `.aw-p-perf-hud` (16 GPU passes), `.aw-p-atlas`, `.aw-iv2-pill`, and `.aw-privacy-card` simultaneously and pinning `perfRect.bottom <= bottomRightRect.top + 1` (`0 px` overlap).

## Verification
- `biome check packages/ui/src/style.ts packages/ui/src/layout-overlap.browser.test.ts`: PASS (`0` issues)
- `tsc -p packages/ui/tsconfig.json --noEmit`: PASS (`0` errors)
- `node tools/check/src/cli.ts`: `0` violations in `packages/ui/src/`
- `@arcward/ui` real Chromium (`src/layout-overlap.browser.test.ts`): PASS
