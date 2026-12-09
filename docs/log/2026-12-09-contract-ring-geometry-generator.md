# 2026-12-09 — Core Contract: Parametric Ring Geometry & Pluggable World Generator (Refs #2219)

- **Tool / model:** Antigravity (`gemini-4-neon`), agent `m2-craft`
- **Branch:** `antigravity/contract-ring-geometry-generator`
- **Scope:** `packages/core/src/ring-spec.ts`, `packages/core/src/ring-spec.test.ts` (strictly additive `contract` PR; zero changes outside `packages/core` and `docs/log`)

## What changed

Following Paul's approval of `#2219` (O'Neill Cylinders Option A -> Option B + pluggable world generation), added strictly optional, backward-compatible fields and default constants to `packages/core/src/ring-spec.ts`:

- Types:
  - `RingEnds = 'rim' | 'caps'`
  - `KnownWorldGenerator = 'ring-v1' | 'oneill-habitat-v1' | 'oneill-banded-v1'`
  - `WorldGeneratorId = KnownWorldGenerator | (string & {})` (open union matching `RingClass` / `StarClass`)
- Constants:
  - `DEFAULT_RING_ENDS = 'rim'`
  - `DEFAULT_RING_BANDS = 1`
  - `DEFAULT_WORLD_GENERATOR = 'ring-v1'`
  - `CYLINDER_CIRC_QUANTUM_M = 4_096` (`tileEdgeM(6)` = `LOCAL_CELL0_M`, exact multiple of `TILE_BASE_M = 64 m` and level-5 `2,048 m` shard size, and divisor of `CIRC_QUANTUM_M = 262,144 m`, guaranteeing exact integer first-octave terrain noise periods and tight Island Three ~20.5 km / Rama ~49.2 km cylinder circumferences with zero wrap seam while leaving open rings untouched)
- Optional additive fields on `RingSpec` and `RingOverrides`:
  - `ends?: RingEnds`
  - `bands?: number`
  - `generator?: WorldGeneratorId`

## Checks

- `node tools/check/src/cli.ts`: **all 13 checks PASS**
- `biome check packages/core/src/ring-spec.ts packages/core/src/ring-spec.test.ts`: **0 issues**
- `vitest run --root packages/core`: **14/14 files, 112/112 tests PASS** (including `3/3` in new `ring-spec.test.ts`)
- Full workspace typecheck (`core`, `ringspec`, `worldgen`, `sim`, `render`, `web`, `collector`): **0 errors**
