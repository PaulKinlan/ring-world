# 2026-12-13 — Fix Terrain Digging Audio, 2nd-Hole & Raycast Aim, Direct `Q` Access, and HUD Right-Edge Clipping (`#5781`)

- **Tool / Model:** `[antigravity auto]` (dig-fixer)
- **Issue:** `#5781`
- **Branch:** `antigravity/fix-digging-ux-raycast-audio`

## Problem Summary
Live playtesting on `rakar-heza?class=bishop` surfaced 5 concrete bugs in interactive terrain digging:
1. Harsh digging SFX (high-Q resonant noise hiss, 2.6 kHz dust static, continuous 55 Hz hum, 0 ms click + dual-sine fracture beep in `packages/audio/src/excavation-bed/`).
2. Inability to reliably dig a 2nd+ hole after the 1st (frozen `world.tick` after OPFS replay causing permanent `cadence` lockout, focus/button interactions, and raycast miss when aiming across/into a freshly carved pit or downhill slope).
3. False `Too far · aim at ground within 16 m` reticle feedback when aiming at nearby ground/slopes/pit walls, plus 0-triangle ghost chunks in `apps/web/src/digging/{boot.ts,render-bridge.ts}` creating empty 16 m × 16 m `TerrainPass` cutout footprints.
4. Digging inaccessible directly via `Q` on bare `/` without navigating into the Tools menu first.
5. `.aw-digging-hud` panel clipping off the right edge of the viewport inside `.aw-area.aw-top-right` (`Q carve · Shif...`, `Seam Grid: O...`).

## Work In Progress
- Root-cause audit complete; implementing all 5 fixes + unit & browser regression tests inside `#5781` scope.
- Measurements and full `pnpm check --strict` receipts will be appended before marking Ready.
