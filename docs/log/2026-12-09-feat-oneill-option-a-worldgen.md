# 2026-12-09 — O'Neill Cylinders Option A Core & Pluggable WorldGenerator Registry (Refs #2219)

- **Tool / model:** Antigravity (`gemini-4-neon`), agent `m2-craft`
- **Branch:** `antigravity/feat-oneill-option-a-worldgen`
- **Scope:** `packages/ringspec/src/{constants,generate,validate,presets,index,cylinder.test}.ts`, `packages/worldgen/src/context/ring-context.ts`, `packages/worldgen/src/generators/{types,ring-v1,oneill-habitat-v1,registry,public,generators.test}.ts`, generated `packages/worldgen/src/index.ts`

## What changed

Implements **PR 2 (Option A Core + Pluggable WorldGen)** of the approved `#2219` O'Neill Cylinders pipeline on top of the `packages/core` contract (`PR #2381`):

1. **Parametric Closed Cylinders & Presets (`packages/ringspec/`):**
   - Extended `quantiseCircumference(radiusM, range, quantumM = CIRC_QUANTUM_M)` so closed cylinders (`ends === 'caps'`) quantise to `CYLINDER_CIRC_QUANTUM_M = 4_096 m` (`tileEdgeM(6)` = `LOCAL_CELL0_M`) inside `CYLINDER_RADIUS_RANGE_M = [1_000, 100_000]` and `CYLINDER_WIDTH_RANGE_M = [2_000, 500_000]`, with `rimWallHeightM = radiusM`.
   - Omitted default `ends`/`bands`/`generator` properties on open rings so every existing `specFingerprint` and `ringKey` stays 100% bit-exact.
   - Added `cylinderPresets.islandThree` (`C = 20,480 m`, `R = 3,259.5 m`, `D = 6.52 km`, `L = 32 km`, `1 g`) and `cylinderPresets.rama` (`C = 49,152 m`, `R = 7,822.8 m`, `D = 15.65 km`, `L = 50 km`, `0.7 g`) plus full validation in `validate.ts`.
2. **Composable Pluggable `WorldGenerator` Registry (`packages/worldgen/src/generators/`):**
   - Updated `ringContext(spec)` to accept `CYLINDER_CIRC_QUANTUM_M = 4_096 m` when `spec.ends === 'caps'` (preserving exact integer `localPeriodS = c / 4096` across all 12 octaves with zero wrap seam).
   - Added `WorldGenerator` contract (`types.ts`), deterministic Node/Browser/`workerd`-safe registry (`registry.ts`: `registerWorldGenerator`, `unregisterWorldGenerator`, `getWorldGenerator`, `hasWorldGenerator`, `listWorldGenerators`, `generatorForSpec`), bit-exact canonical passthrough `ring-v1` (`ring-v1.ts`), and Option A continuous-land cylinder generator `oneill-habitat-v1` (`oneill-habitat-v1.ts`: radius-scaled pastoral hills, meandering axial waterway, terraced end-cap foothills near `|uNorm| > 0.84`, exact seam-free `generateTile`, `generateOverview`, and `groundFor`).

## Checks & measurements

- `node tools/check/src/cli.ts`: **all 13 checks PASS** (including `determinism`, `exports`, `layers`)
- `biome check`: **0 issues**
- `tsc --noEmit` (`packages/ringspec`, `packages/worldgen`): **0 errors**
- `@arcward/ringspec` Node Vitest: **4/4 files, 33/33 tests PASS** (`golden.test.ts`, 10,000 random names, `cylinder.test.ts`)
- `@arcward/worldgen` `generators.test.ts`: **3/3 PASS** (exact `ring-v1` parity, zero `s = 0` wrap discontinuity on Island Three & Rama, exact shared tile borders, `oneill-habitat-v1 L0 tile = 12.61 ms` via `measureBudget`)
