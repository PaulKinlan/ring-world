# 2026-12-09 — Fix Living Explore & Expedition Loop Live HUD Overlaps and Escape Close

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-living-explore-and-expedition-hud`
- **Scope:** `apps/web/src/living-explore/{boot.ts,living-explore.test.ts}`, `apps/web/src/expedition/{boot.ts,expedition.test.ts}`, `docs/log/2026-12-09-fix-living-explore-and-expedition-hud.md`

## Problems Observed Live on Chrome Apple Metal 3 (`origin/main@85b28797`)

Auditing freshly merged `?flags=living-explore` (`#2425`) and `?flags=expedition-loop` (`#2422`) on live Chrome Apple Metal 3 (`1440×900`):

1. **`?flags=living-explore` (`apps/web/src/living-explore/boot.ts`):**
   - `.aw-explore-modes` used `top: 12px; right: 12px;`, completely burying `Share | Saved` (`146×28 px` overlap).
   - `window.addEventListener('keydown', onKeyDown)` ran in bubble phase after `packages/input/src/capture.ts` called `e.preventDefault()` on `Escape`, so pressing `Escape` failed to close the `Explore Modes` drawer live in Chrome (`escClosed: false`).
2. **`?flags=expedition-loop` (`apps/web/src/expedition/boot.ts`):**
   - Stacking the expanded `220 px` `EXPEDITION` card above `PRIVACY` inside `.aw-area.aw-bottom-right` pushed `101 px` up into the bottom of `PERFORMANCE` (`perf-hud x expedition-loop 304×101 px`).

## Fixes & Verification

- **`apps/web/src/living-explore/boot.ts`:** Moved `.aw-explore-modes` to `top: 12px; right: 168px;` (sitting cleanly to the left of `Share | Saved` and above `PERFORMANCE`) and registered/removed `window` `keydown` symmetrically in capture phase (`true`) so `Escape` closes the drawer cleanly live.
- **`apps/web/src/expedition/boot.ts`:** Centered `.aw-expedition-panel` at bottom-center (`left: 50%; bottom: 12px; transform: translateX(-50%); width: min(304px, calc(100vw - 2rem))`), clearing both `PERFORMANCE` and `PRIVACY` with `0` overlap at `1440×900` and `1280×720`.
- Pinned both layouts in `living-explore.test.ts` and `expedition.test.ts`.
- Verified live on Chrome Apple Metal 3 (`1440×900`, visually inspected): `living-explore` `overlaps: []`, `escClosed: true`, `err = 0`; `expedition-loop` `overlaps: []`, `err = 0`; plus `node tools/check/src/cli.ts`, `biome`, `tsc`, `vitest`, and `vite build`.
