# Task log: `#7111` — Modularize `packages/render/src/terrain/select.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7111` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-terrain-select-split-7111`

## Summary

Split `packages/render/src/terrain/select.ts` (919 LOC) into a strictly acyclic four-module layout (`select-frustum.ts`, `select-wasm.ts`, `select-ts.ts`, `select.ts`) preserving 100% public export parity, CDLOD 2:1 balance & morph alignment, WASM & TS fallback tile selection, curvature bias integration, and zero `performance.now()` calls, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-919` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/terrain/select-frustum.ts` | Shared constants, `SelectParams`/`SelectedTile`/`SelectScratch` types, `createSelectScratch`, `computeMorphStartRatio`, `buildFrustumPlanes`, `tileIntersectsFrustum` | 283 |
| `packages/render/src/terrain/select-wasm.ts` | WAT/WASM CDLOD tile selection driver (`selectTilesIntoWasm`) | 120 |
| `packages/render/src/terrain/select-ts.ts` | Pure-TS CDLOD quadtree traversal fallback, LOD multiplier cap search, draw-distance cap search, closest-tile insertion sort (`selectTilesIntoTs`) | 302 |
| `packages/render/src/terrain/select.ts` | `HIGH_LOD_BASE_CAP`, `maxTerrainLevelForCircumference`, `computeLodMultiplier`, `defaultMaxDrawDist`, `selectTilesInto`, `selectTiles`, public re-exports | 248 |
| `packages/render/src/terrain/select-barrel.test.ts` | Node parity & invariant locks (`<= 600` LOC, `0` `performance.now()`, acyclic DAG, 10 exported symbols & scratch parity) | 73 |

## Invariants preserved

- **Public API parity:** All 10 runtime exports (`HIGH_LOD_BASE_CAP`, `MAX_TILE_LEVEL`, `MIN_LOD_MULTIPLIER`, `computeLodMultiplier`, `computeMorphStartRatio`, `createSelectScratch`, `defaultMaxDrawDist`, `maxTerrainLevelForCircumference`, `selectTiles`, `selectTilesInto`) and 3 exported types (`SelectedTile`, `SelectParams`, `SelectScratch`) preserved unchanged from `packages/render/src/terrain/select.ts`.
- **CDLOD / WASM / curvature parity:** Verified across `select.test.ts` (`15/15`), `wasm.test.ts` (`3/3`), `curvature-cdlod.test.ts` (`6/6`), `stream.test.ts` (`14/14`), and `queue.test.ts` (`7/7`).
- **Zero-alloc & zero wall-clock timing:** Reuses pre-allocated `SelectScratch` + `_frustumSampleDs` with zero per-frame allocations and zero `performance.now()` calls.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/terrain/select*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed (`Checked 7 files in 48ms`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/select.test.ts src/terrain/select-barrel.test.ts src/terrain/wasm.test.ts src/terrain/curvature-cdlod.test.ts src/terrain/stream.test.ts src/terrain/queue.test.ts` — `6 passed (6)` (`48 passed (48)` in `835ms`)
- `env -u CI pnpm check --strict --browser=none` — running on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Full/targeted Chromium WebGPU browser tests and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
