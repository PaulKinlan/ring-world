# Log: modularize `packages/worldgen/src/water/network/tree.ts` (`#7105`)

- **Issue:** `#7105` (`Refs #5374`)
- **Scope:** Split `packages/worldgen/src/water/network/tree.ts` (`877` LOC) into clean, strictly acyclic `<= 600` LOC submodules under `packages/worldgen/src/water/network/`, remove `"packages/worldgen/src/water/network/tree.ts"` from `tools/check/src/ratchets/god-files-allowlist.json` (`-877` allowlist cap LOC), and lock exports/LOC/DAG/no-`performance.now()` with `tree-barrel.test.ts`.

## Design & Module Split

1. `packages/worldgen/src/water/network/tree-types.ts` (`209` LOC)
   - Drainage cell flags (`CELL_*`), direction tables (`DOWN_*`), discharge thresholds (`STREAM_Q`, `RIVER_Q`, `CHANNEL_MIN_CELLS`), shared types (`ProvinceLatticeBounds`, `NetworkCrossing`, `Feature`, `WaterNetwork`, `Build`), `provinceLatticeBoundsInto`, `latticeCellM`, `downIndex`, and `channelShape`.
2. `packages/worldgen/src/water/network/tree-ground.ts` (`264` LOC)
   - Coarse terrain & routing noise sampling (`populateProvinceGroundAndMask`), binary min-`Heap`, and `nearestInCell`.
3. `packages/worldgen/src/water/network/tree-build.ts` (`422` LOC)
   - Priority-flood drainage assembly, inflow elevation caps, discharge accumulation (`buildTree`, `buildTreePooled`, `buildTreeTs`), and channel/lake classification (`finishTree`).
4. `packages/worldgen/src/water/network/tree.ts` (`33` LOC)
   - Pure facade preserving all `25` runtime exports and `5` TypeScript interfaces with zero runtime overhead.
5. `packages/worldgen/src/water/network/tree-barrel.test.ts` (`83` LOC)
   - Locks exact runtime export parity (`25/25`), `<= 600` LOC per module, zero `performance.now()`, and strictly acyclic local imports.
6. `apps/web/dev/rolldown-chunks.ts`
   - Verified `LAYERS_CHUNK_GROUP` (`water[\\/](?:carve|fine|network|wasm)`) matches the `water/network/` directory prefix; `dev/worklet-dist.test.ts` passed (`bootClosure=54`) with zero bundler rule changes needed.

## Verification & Measurements

- Line counts (`wc -l`):
  - `tree.ts`: `33` LOC
  - `tree-types.ts`: `209` LOC
  - `tree-ground.ts`: `264` LOC
  - `tree-build.ts`: `422` LOC
  - `tree-barrel.test.ts`: `83` LOC
- `pnpm exec biome check --write`: passed (`28` files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `env -u CI pnpm --filter @arcward/worldgen exec vitest run --project node src/water/network/`: `6` files / `38` tests passed in `2.33s` (`network.test.ts` `21/21`, `flood.test.ts` `6/6`, `wasm.test.ts` `5/5`, `preview.test.ts` `2/2`, `golden.test.ts` `1/1`, `tree-barrel.test.ts` `3/3`).
- `env -u CI pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`1/1` in `2.25s`, `bootClosure=54`).
- `node tools/check/src/cli.ts --skip-bundle-budget`: all repo checks passed.
- **Stage-1 (`14d23f642`):** `env -u CI pnpm check --strict --browser=none` passed (`pnpm check passed on 14d23f642 in 111 s`, `repo checks`, `20/20` affected tasks, `@arcward/worldgen:test:node` `189 passed | 1 skipped (190)` / `1085 passed | 1 skipped (1086)`, `bundle-budget` passed).
- **Stage-2 (`08582e188` after merging `origin/main@4b47a5329`):** full `env -u CI pnpm check` passed (`pnpm check passed on 08582e188 in 120 s`), including `@arcward/worldgen:test:browser` `23/23` files / `34/34` tests in `3.57s` (`src/water/network/golden.browser.test.ts` `1/1` in `67ms`, `browser tests (full: @arcward/worldgen): passed in 4.5 s`), `repo checks` `24/24`, and post-build `bundle-budget`.
