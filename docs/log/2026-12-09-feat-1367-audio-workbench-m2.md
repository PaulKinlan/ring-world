# 2026-12-09 — Audio workbench M2 footsteps & weather audition controls (`#1367`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1367`

## What changed
- **`packages/audio/workbench/index.html` & `packages/audio/workbench/main.ts`:**
  - Added an **M2 Footsteps & Weather audition** fieldset alongside the wind, ambience, and macro soundscape sliders:
    - Footstep material selector (`grass`, `sand`, `rock`, `snow`, `water`, `foundation`, `metal`), impact intensity slider, and one-shot `Trigger step (L/R)` (alternating `±0.14` stereo pan) + `Trigger landing impact` buttons driven by `startFootstepAudio`.
    - Rainfall intensity slider (coupled with live shelter, submerged, air density, and mono controls) plus `Thunder 0.5 km (1.5 s)`, `Thunder 3 km (8.7 s)`, and `Thunder 10 km (29.2 s)` strike triggers driven by `startWeatherAudio`, surfacing live WCAG `lastThunder` captions in the stats panel.
  - Ensured clean race-safe teardown of both `footsteps` and `weather` handles across rapid mode switches, startup failures, and `Stop`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/audio` `typecheck` & Biome lint (`0` issues): PASS
