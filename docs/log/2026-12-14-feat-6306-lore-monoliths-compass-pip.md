# 2026-12-14 Feat `#6306` — Hero-Landmark Lore Scan & Compass Bearing Pip

**Author:** `[antigravity player-controller]`
**Issue:** `#6306` (`enhancement`, `size-M`)
**Branch:** `antigravity/feat-6306-lore-monoliths-compass-pip`

## Goal

Improve the first-3-minutes exploration loop (`#5375`) by:
1. Including `heroLandmarksNear` monoliths, portals, and spires in `apps/web/src/lore-decoder/site-scan.ts`.
2. Adding a subtle, muted bearing pip (`targetBearingDeg` / `targetLabel`) to `packages/ui/src/panels/compass/panel.ts` (`packages/ui/src/panels/compass/format.ts`).
3. Wiring `first-light:next`, active `journeyClue`, and nearest nearby hero landmark / echo-stone (`<= 800 m`) cleanly onto the compass bearing pip without HUD clutter.

## Status

- Branch created from `origin/main` (`979a5be32`) and inspection in progress.
