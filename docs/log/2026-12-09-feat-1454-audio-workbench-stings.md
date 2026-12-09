# 2026-12-09 — Audio workbench UI & ring-seeded earned-moment stings controls (`#1454`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1454`

## What changed
- **`packages/audio/workbench/index.html` & `packages/audio/workbench/main.ts`:**
  - Added an **M2 UI & Ring-Seeded Earned Stings** fieldset with a ring seed input displaying the live derived modal harmonic palette (`ringPaletteFromSeed`), independent `UI cue gain` and `Earned music gain` sliders, and one-shot audition buttons for all 6 cue kinds (`UI click`, `Survey tick`, `Waypoint lock`, `Discovery`, `Dawn`, `Arch reveal`).
  - Supports standalone sting auditioning even before starting wind/ambience/soundscape, shares the active `AudioContext` when running, surfaces live WCAG `lastStingCaption` in the stats readout, and disposes cleanly across mode switches, startup errors, and `Stop`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/audio` `typecheck` & Biome lint (`0` issues): PASS
