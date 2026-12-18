# Task log: `#7111` — Modularize `packages/render/src/terrain/select.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7111` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-terrain-select-split-7111` (merged `origin/main@798cbf495`)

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
- `env -u CI pnpm check --strict --browser=none` — `pnpm check passed on 55cc79ffe in 50 s` (`repo checks` `24/24` in `5.9 s`, `10/10` tasks in `43.9 s`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/render:test:node` `352/352` `2,561/2,561`, `@arcward/web:test:node` `502/502` `2,987/2,987`, `0` Chromium)

### Stage-2 (with `[chromium-slot GRANTED]`, `origin/main@798cbf495`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test head `110397db5` — `pnpm check passed on 110397db5 in 130 s`:
  - `repo checks`: passed in `5.2 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `57.0 s` (`@arcward/render:test:node` `353/353` `2,564/2,564`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/web:test:node` `503/503` `2,989/2,989`, `bundle-budget: passed`)
  - `@arcward/render:test:browser`: `181 passed | 1 skipped (182)`, `566 passed | 1 skipped (567)` in `51.1 s` (`apple · metal-3`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `110397db5` — `17 passed (17)` in `32.46s` (`7/7` `apple · metal-3` visual refs):
  - `ref-first-light`: `0.02%` changed (`14/57600` px, mean Δ=`0.18`, `166ms+2157ms`, `apple · metal-3`)
  - `ref-from-the-ridge`: `1.24%` changed (`717/57600` px, mean Δ=`0.67`, `152ms+2105ms`, `apple · metal-3`)
  - `ref-high-day`: `0.43%` changed (`250/57600` px, mean Δ=`3.29`, `164ms+12502ms`, `apple · metal-3`)
  - `ref-into-the-ground`: `0.03%` changed (`15/57600` px, mean Δ=`3.34`, `190ms+2122ms`, `apple · metal-3`)
  - `ref-into-the-star`: `0.17%` changed (`100/57600` px, mean Δ=`0.26`, `155ms+2109ms`, `apple · metal-3`)
  - `ref-long-dusk`: `0.04%` changed (`23/57600` px, mean Δ=`0.18`, `147ms+2099ms`, `apple · metal-3`)
  - `ref-under-the-plate`: `0.02%` changed (`11/57600` px, mean Δ=`0.34`, `201ms+3109ms`, `apple · metal-3`)
- Final exact-head `pnpm check` run after committing this log update (code/test tree identical to `110397db5`).
