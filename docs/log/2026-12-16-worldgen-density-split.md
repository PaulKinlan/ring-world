# 2026-12-16: Modularize `packages/worldgen/src/life/placement/density.ts` (#6903)

Split the 2,678-LOC `packages/worldgen/src/life/placement/density.ts` god file into seven cohesive acyclic submodules plus a thin barrel and graduated it cleanly out of `tools/check/src/ratchets/god-files-allowlist.json` (`-2,678` cap LOC, zero allowlist entries remaining).

## Architecture & Module Breakdown

Dependency DAG (strictly acyclic):
`density-context.ts` -> `density-province.ts` -> `density-noise.ts` -> `density-base.ts` -> `density-batch.ts` / `density-eval.ts` (+ `density-carve.ts`) -> `density.ts`

| File | LOC | Responsibility |
| --- | ---: | --- |
| `packages/worldgen/src/life/placement/density.ts` | 34 | Public facade re-exporting all existing named symbols and types identically |
| `packages/worldgen/src/life/placement/density-context.ts` | 584 | Compiled `PlantContext`, species compilation, scalar `plantCover` and `speciesDensity` |
| `packages/worldgen/src/life/placement/density-province.ts` | 417 | Per-tile 256 m Voronoi province bounds & active-site fast lookup (`evalActiveProvinceInto`) |
| `packages/worldgen/src/life/placement/density-noise.ts` | 325 | Tile-cached cover/clump gradient noise, Pass-1 `evalCellPreTerrain`, shared placement constants |
| `packages/worldgen/src/life/placement/density-base.ts` | 490 | Hoisted single-province base height, WASM combine, `evalDxPairBase`, and `evalDyPairBase` |
| `packages/worldgen/src/life/placement/density-carve.ts` | 364 | Per-tile hoisted river/gully carving evaluator (`TileCarveFast`, `evalCarveFast`) |
| `packages/worldgen/src/life/placement/density-batch.ts` | 239 | `evalSpeciesHabitatBatch`, `ensureLifePass2RingParams`, custom generator Pass-2 helper |
| `packages/worldgen/src/life/placement/density-eval.ts` | 526 | Pass-2 `evalCellTerrainProb` terrain probability & central-difference slope-stencil evaluator |

Total modularized LOC across `density*.ts` implementation files: `2,979` (plus existing `density.test.ts` at `212` LOC). Max file size is `584` LOC (under the 600-LOC threshold).

## Performance & Parity Preservation

During the initial split, Vite SSR export-getter lookups for cross-module numeric constants (`INV_TILE_BASE`, `INV_PROVINCE_BLEND`, `PROVINCE_BLEND_WIDTH`), mutable scratch blends, and cross-file cached noise calls caused `life/placePlants-L2` pure-TS in `src/life/life.bench.ts` to slow from `5,385.2 us` to `8,647.6 us`.

To preserve hot-loop performance without duplicating algorithmic logic:
- Kept scalar reciprocal constants and module-local scratch `ProvinceBlend` buffers local to each hot-path evaluator (`density-context.ts`, `density-province.ts`, `density-noise.ts`, `density-base.ts`, `density-batch.ts`, `density-eval.ts`).
- Co-located `evalCellPreTerrain` in `density-noise.ts` alongside `evalCoverCached` / `evalClumpCached` and co-located `evalDyPairBase` in `density-base.ts` alongside `evalDxPairBase` and `combineWasmBaseHeight`.

Measured `src/life/life.bench.ts` (`--project "node (bench)"`):
- Baseline `origin/main` before edits: `placePlants-L2` pure-TS `5,385.2 us` / WASM `239.8 us` (`22.46x`), `placePlants-L2-v2` pure-TS `20,872.2 us` / WASM `404.7 us` (`51.58x`).
- After hot-loop localization: `placePlants-L2` pure-TS `6,158.3 us` / WASM `248.4 us` (`24.79x`), `placePlants-L2-v2` pure-TS `23,335.9 us` / WASM `408.8 us` (`57.08x`).
- `pass2-batch/wasm.test.ts` 5-preset forested tiles: `0.917 ms/tile` (budget `2 ms`), V2 dense forests: `0.918 ms/tile` (budget `2 ms`), `0`-ULP bit-for-bit parity verified across all ring classes, carve modes `0..5`, wrap seams, rims, Option B, and V2 terrain.

## Verification

- `pnpm exec biome check --write packages/worldgen/src/life/placement/density*.ts`: 9 files clean.
- `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json`: passed (`0` errors).
- `vitest run --project node` across all 9 placement test files (`density.test.ts`, `place.test.ts`, `profiles.test.ts`, `golden.test.ts`, `v2-grounding.test.ts`, `generator-grounding.test.ts`, `wasm/placement-wasm.test.ts`, `wasm/pass2-batch/wasm.test.ts`, `life/wasm/wasm.test.ts`): `9/9` files passed (`50/50` tests).
- Stage-1 full non-browser workspace check (`env -u CI pnpm check --strict --browser=none`) run on latest commit before opening Ready / Stage-2 queue.
