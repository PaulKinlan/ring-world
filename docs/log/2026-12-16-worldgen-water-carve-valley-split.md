# Log: modularize `packages/worldgen/src/water/carve/valley.ts` (`#7056`)

- **Issue:** `#7056`
- **Scope:** Split `packages/worldgen/src/water/carve/valley.ts` (`999` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules under `packages/worldgen/src/water/carve/`, graduate `"packages/worldgen/src/water/carve/valley.ts"` from `tools/check/src/ratchets/god-files-allowlist.json` (`-999` allowlist cap LOC), and lock the export surface and import DAG with `valley-dag.test.ts`.

## Design & Module Split

1. `packages/worldgen/src/water/carve/valley-types.ts` (`70` LOC)
   - Constants (`BANK_M`, `BANK_INNER_SLOPE`, `VALLEY_FLOOR_SLOPE`, `LEVEE_SLOPE`, `SINK_M`, `SHORE_SLOPE`, `LAKE_BED_SLOPE`, `SHORE_HOLD_SHARE`, `DAMP_MIN_M`, `SHORE_WAVE_SHARE`, `SHORE_WAVE_MAX_M`, `SHORE_NOISE_SHARE`, `SHORE_NOISE_FADE_L`), `WaterInfo` / `emptyWaterInfo`, `CarveSet` / `createCarveSet`, and `relS`.
2. `packages/worldgen/src/water/carve/valley-gather.ts` (`177` LOC)
   - Voronoi/lattice region culling (`gatherRegion`) and scratch candidate arrays.
3. `packages/worldgen/src/water/carve/valley-eval.ts` (`547` LOC)
   - Zero-alloc scratch buffers, periodic/plain 2D shoreline noise, meander segment distance (`segDistance`), flow tangent (`segFlowDir`), fine grid lookup (`fineGridBlockAt`), segment evaluation (`evalSegmentsInBlock`), unified lake contribution helper (`pushLakeContribution` shared by `evalFineLakes` and `evalCoarseLake`), and delta combiner (`combineCarveDeltas`).
4. `packages/worldgen/src/water/carve/valley-carve.ts` (`245` LOC)
   - `applyGullies`, `carveInSet`, `pointBlockCache`, `carvePoint`, and `resetPointCache`.
5. `packages/worldgen/src/water/carve/valley.ts` (`15` LOC)
   - Pure facade preserving all `8` runtime exports (`BANK_INNER_SLOPE`, `BANK_M`, `carveInSet`, `carvePoint`, `createCarveSet`, `emptyWaterInfo`, `gatherRegion`, `resetPointCache`) and types (`CarveSet`, `WaterInfo`).
6. `packages/worldgen/src/water/carve/valley-dag.test.ts` (`70` LOC)
   - Locks exact runtime exports, `<= 600` LOC ceiling across all `valley*.ts` files, and strictly acyclic local imports.
7. `apps/web/dev/rolldown-chunks.ts`
   - Verified `water[\\/](?:carve|fine|network|wasm)` already matches the `water/carve/` directory prefix; no bundle-splitter edit needed.

## Verification & Measurements

- Line counts (`wc -l`):
  - `valley.ts`: `15` LOC
  - `valley-types.ts`: `70` LOC
  - `valley-gather.ts`: `177` LOC
  - `valley-eval.ts`: `547` LOC
  - `valley-carve.ts`: `245` LOC
  - `valley-dag.test.ts`: `70` LOC
- `pnpm exec biome check --write packages/worldgen/src/water/carve/ tools/check/src/ratchets/god-files-allowlist.json`: passed (`Checked 33 files in 52ms`).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `env -u CI pnpm --filter @arcward/worldgen exec vitest run --project node src/water/`: `18` test files passed (`113` tests passed in `4.10s`), including:
  - `valley-dag.test.ts`: `3/3` passed (`3ms`).
  - `tile-wasm/wasm.test.ts`: bit-for-bit WASM vs JS `carveInSet` parity passed; small `L0 river=0.318ms` (`norm=0.273ms`, `3.94x`), `L12=0.489ms` (`7.13x`, `factor=1.16`); great `L0 river=0.529ms` (`5.74x`), `L12=0.781ms` (`1.50x`).
  - `gather-bounds.test.ts`: `offRing20=0.0083 ms`, `warmGenTile10=0.259 ms/tile` (`factor=1.00`).
  - `fine/fine.test.ts`: `L12` warm tile generation `0.28 ms` (orbital), `0.42 ms` (tuned), `0.11 ms` (great) vs `4 ms` budget.
- `node tools/check/src/cli.ts --skip-bundle-budget`: all repo checks passed.
- **Stage-1 (`f7aae81a9`):** `env -u CI pnpm check --strict --browser=none` passed (`pnpm check passed on f7aae81a9 in 95 s`, `repo checks`, `20/20` affected tasks, `@arcward/worldgen:test:node` `186 passed | 1 skipped (187)` / `1077 passed | 1 skipped (1078)`, `bundle-budget` passed).
- **Stage-2 (`ea67e46b4` after merging `origin/main@c73a65b66`):** full `env -u CI pnpm check` passed (`pnpm check passed on ea67e46b4 in 105 s`), including `@arcward/worldgen:test:browser` `23/23` files / `34/34` tests in `3.02s` (`browser tests (full: @arcward/worldgen): passed in 3.9 s`), `repo checks` `24/24`, and post-build `bundle-budget`.
