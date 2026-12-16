# Log: modularize `packages/worldgen/src/water/fine/carve.ts` (`#7113`)

- **Issue:** `#7113` (`Refs #5374`)
- **Scope:** Split `packages/worldgen/src/water/fine/carve.ts` (`870` LOC) into clean, strictly acyclic `<= 600` LOC submodules under `packages/worldgen/src/water/fine/`, remove `"packages/worldgen/src/water/fine/carve.ts"` from `tools/check/src/ratchets/god-files-allowlist.json` (`-870` allowlist cap LOC), and lock exports/LOC/DAG/no-`performance.now()` with `carve-barrel.test.ts`.

## Design & Module Split

1. `packages/worldgen/src/water/fine/carve-buckets.ts` (`97` LOC)
   - `FINE_BUCKET_PAD` and `buildFineBucketsAndLakeNearFallback` (pure-TypeScript 1-cell halo CSR segment bucketing and 2x2 `lakeNear` stencil mask).
2. `packages/worldgen/src/water/fine/carve-prepare.ts` (`546` LOC)
   - `prepareSubLattice` and `prepareSubLatticeTs` (channel/crossing clamping, SoA segment assembly, WASM bucketing with TS fallback, lake fields, and gully direction calculation).
3. `packages/worldgen/src/water/fine/carve-grid.ts` (`246` LOC)
   - `fineBlockCacheKey`, `fineBlockEdgeM`, `fineCarveBlockAt` (128-entry LRU cache), `FineCarveGrid` / `createFineCarveGrid`, `gatherFineCarves`, and `clearFineCarveCache`.
4. `packages/worldgen/src/water/fine/carve.ts` (`14` LOC)
   - Pure facade preserving all `8` runtime exports (`clearFineCarveCache`, `createFineCarveGrid`, `fineBlockCacheKey`, `fineBlockEdgeM`, `fineCarveBlockAt`, `gatherFineCarves`, `prepareSubLattice`, `prepareSubLatticeTs`) and `FineCarveGrid` interface with zero runtime overhead.
5. `packages/worldgen/src/water/fine/carve-barrel.test.ts` (`66` LOC)
   - Locks exact runtime export parity (`8/8`), `<= 600` LOC per module, zero `performance.now()`, and strictly acyclic local imports.
6. `apps/web/dev/rolldown-chunks.ts`
   - Verified `LAYERS_CHUNK_GROUP` (`water[\\/](?:carve|fine|network|wasm)`) matches the `water/fine/` directory prefix; `dev/worklet-dist.test.ts` passed (`bootClosure=54`) with zero bundler rule changes needed.

## Verification & Measurements

- Line counts (`wc -l`):
  - `carve.ts`: `14` LOC
  - `carve-buckets.ts`: `97` LOC
  - `carve-prepare.ts`: `546` LOC
  - `carve-grid.ts`: `246` LOC
  - `carve-barrel.test.ts`: `66` LOC
- `pnpm exec biome check --write`: passed (`18` files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `env -u CI pnpm --filter @arcward/worldgen exec vitest run --project node src/water/`: `19` files / `116` tests passed in `4.09s` (`fine.test.ts` `21/21` with `L12` warm `0.29 ms` orbital / `0.40 ms` tuned / `0.11 ms` great vs `4 ms` budget; `fine/wasm/wasm.test.ts` `6/6`; `carve-barrel.test.ts` `3/3`).
- `env -u CI pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`1/1` in `2.77s`, `bootClosure=54`).
- `node tools/check/src/cli.ts --skip-bundle-budget`: all repo checks passed.
