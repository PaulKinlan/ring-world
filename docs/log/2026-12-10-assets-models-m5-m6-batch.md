# 2026-12-10 — Batch-Publish 10 M5 / M6 / Wave-700 Procedural 3D Runtime GLBs (`57 -> 67` models)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-m5-m6-batch`
- **Scope:** Strictly `assets/models/**` (updated `manifest.json` + 10 model folders with `.glb` & `SOURCE.md`) + this log file (zero edits to generators, `packages/**`, or `pnpm-lock.yaml`).

## Published runtime GLBs (`57 -> 67` committed models)

1. **`station/seastack-signal-arch`** (`seastack-signal-arch.ts`, `buildSeastackSignalArchModel`)
   - `assets/models/station/seastack-signal-arch/seastack-signal-arch.fd0d810e.glb` (`512,576 B`, `18,276` verts, `[6092, 5000, 1000]`) + `SOURCE.md`
2. **`ruin/cenote-water-sanctuary`** (`cenote-water-sanctuary.ts`, `buildCenoteWaterSanctuaryModel`)
   - `assets/models/ruin/cenote-water-sanctuary/cenote-water-sanctuary.031bb3a6.glb` (`318,156 B`, `11,352` verts, `[3784, 3000, 600]`) + `SOURCE.md`
3. **`station/rim-launch-gantry`** (`rim-launch-gantry.ts`, `buildRimLaunchGantryModel`)
   - `assets/models/station/rim-launch-gantry/rim-launch-gantry.4b73dc71.glb` (`451,112 B`, `15,912` verts, `[5304, 5000, 1000]`) + `SOURCE.md`
4. **`station/builders-jump-gate`** (`builders-jump-gate.ts`, `buildBuildersJumpGateModel`)
   - `assets/models/station/builders-jump-gate/builders-jump-gate.d1ad9ed4.glb` (`536,912 B`, `19,212` verts, `[6404, 5000, 1000]`) + `SOURCE.md`
5. **`prop/shelter-wall-module`** (`modular-shelter-kit.ts`, `buildShelterWallModule`)
   - `assets/models/prop/shelter-wall-module/shelter-wall-module.94cf278e.glb` (`145,860 B`, `5,268` verts, `[1756, 1000, 250]`) + `SOURCE.md`
6. **`prop/shelter-roof-canopy`** (`modular-shelter-kit.ts`, `buildShelterRoofCanopy`)
   - `assets/models/prop/shelter-roof-canopy/shelter-roof-canopy.9771f146.glb` (`108,416 B`, `3,828` verts, `[1276, 1000, 250]`) + `SOURCE.md`
7. **`prop/shelter-hearth-beacon`** (`modular-shelter-kit.ts`, `buildShelterHearthBeacon`)
   - `assets/models/prop/shelter-hearth-beacon/shelter-hearth-beacon.072816f6.glb` (`137,432 B`, `4,944` verts, `[1648, 1000, 250]`) + `SOURCE.md`
8. **`station/repairable-transit-hub`** (`repairable-transit-hub.ts`, `buildRepairableTransitHubModel`)
   - `assets/models/station/repairable-transit-hub/repairable-transit-hub.98b4fcc9.glb` (`457,040 B`, `16,140` verts, `[5380, 5000, 1000]`) + `SOURCE.md`
9. **`prop/survival-workbench`** (`survival-workbench.ts`, `buildSurvivalWorkbenchModel`)
   - `assets/models/prop/survival-workbench/survival-workbench.cedefe16.glb` (`212,632 B`, `7,836` verts, `[2612, 1000, 250]`) + `SOURCE.md`
10. **`craft/orbital-jump-ship`** (`orbital-jump-ship.ts`, `buildOrbitalJumpShipModel`)
   - `assets/models/craft/orbital-jump-ship/orbital-jump-ship.f8cbe93f.glb` (`463,880 B`, `16,680` verts, `[5560, 4000, 800]`) + `SOURCE.md`

## Verification

- `pnpm models check`: **PASS (`67 models`)**
- `node tools/check/src/cli.ts`: **PASS (`17/17`, incl. `pr-quality-guards`)**
- `@arcward/render` Node Vitest (`src/models/glb-wasm.test.ts`, `src/models/pass.test.ts`): **PASS (`2/2` files, `11/11` tests, `777 ms`; WAT/WASM GLB decoder matches TS fallback across all 67 committed `.glb` assets)**
