# Session log: modularize `packages/sim/src/rim-ascender/model.ts` (#6946)

- **Date:** 2026-12-16
- **Issue:** #6946 (Refs #5374)
- **Branch:** `antigravity/sim-rim-ascender-split-6946`

## Summary

Split `packages/sim/src/rim-ascender/model.ts` (`1,676` LOC — the largest remaining god-file in `packages/sim`) into 6 strictly acyclic files all `<= 509` LOC (`<= 600` LOC ceiling), preserving all 20 public exports and deterministic pure IEEE-754 arithmetic identically:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/sim/src/rim-ascender/model-math.ts` | `290` | Deterministic IEEE-754 exact sqrt/hypot/exp/ln + ring geometry & `offsetRimAscenderPosInPlace` helpers |
| `packages/sim/src/rim-ascender/model-atmosphere.ts` | `290` | Rim-wall atmosphere & instantaneous funicular climb force evaluation |
| `packages/sim/src/rim-ascender/model-climb.ts` | `404` | Full rim-wall funicular climb trajectory solver (`solveRimClimbProfile`) |
| `packages/sim/src/rim-ascender/model-skytrack.ts` | `226` | Magnetic vacuum sky-track launch & ballistic coast solver (`solveRimSkyTrackLaunch`) |
| `packages/sim/src/rim-ascender/model-reentry.ts` | `509` | Comfort-limited atmospheric re-entry stepper & profile solver |
| `packages/sim/src/rim-ascender/model.ts` | `107` | End-to-end `compareRimVsSeaLevelFlight` + re-exports preserving all 20 public functions |

Graduated `packages/sim/src/rim-ascender/model.ts` (`1,676` LOC cap) completely out of `tools/check/src/ratchets/god-files-allowlist.json`.
