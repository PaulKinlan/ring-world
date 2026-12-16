# Log: modularize `packages/worldgen/src/life/shapes/grow.ts` (`#7075`)

- **Issue:** `#7075` (`Refs #5374`)
- **Scope:** Split `packages/worldgen/src/life/shapes/grow.ts` (`888` LOC) into clean, strictly acyclic `<= 600` LOC submodules under `packages/worldgen/src/life/shapes/`, remove `"packages/worldgen/src/life/shapes/grow.ts"` from `tools/check/src/ratchets/god-files-allowlist.json` (`-888` allowlist cap LOC), and lock exports/LOC/DAG/no-`performance.now()` with `grow-barrel.test.ts`.

## Design & Module Split

1. `packages/worldgen/src/life/shapes/grow-types.ts` (`260` LOC)
   - `SkeletonBranch` / `BuildContext` types, `buildCurvedBranch`, `sampleAlongBranch`, `addFoliageRosette`, `targetClusterBudget`, and `sanitizePlantShape`.
2. `packages/worldgen/src/life/shapes/grow-excurrent.ts` (`217` LOC)
   - `growExcurrentTree` (`cone`, `column`, and needle `weeping` conifers).
3. `packages/worldgen/src/life/shapes/grow-decurrent.ts` (`295` LOC)
   - `growDecurrentTree` (`round`, `umbrella`, palm, and `weeping` broadleaf/frond trees).
4. `packages/worldgen/src/life/shapes/grow.ts` (`144` LOC)
   - Public facade `growTree` (validation, grammar dispatch to `growAlienCanopyMesh`, excurrent/decurrent growth, LOD 0 + LOD 1 mesh assembly and finalize).
5. `packages/worldgen/src/life/shapes/grow-barrel.test.ts` (`57` LOC)
   - Locks exact runtime export parity (`growTree`), `<= 600` LOC ceiling per module, zero `performance.now()`, and strictly acyclic local imports.
6. `apps/web/dev/rolldown-chunks.ts`
   - Verified `WORLDGEN_SHARED_GROUP` covers `packages/worldgen/src/` excluding `generators/*-v*.ts`, and `dev/worklet-dist.test.ts` passed (`bootClosure=54`) with zero bundler rule changes needed.

## Verification & Measurements

- Line counts (`wc -l`):
  - `grow.ts`: `144` LOC
  - `grow-types.ts`: `260` LOC
  - `grow-excurrent.ts`: `217` LOC
  - `grow-decurrent.ts`: `295` LOC
  - `grow-barrel.test.ts`: `57` LOC
- `pnpm exec biome check --write`: passed (`22` files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `env -u CI pnpm --filter @arcward/worldgen exec vitest run --project node src/life/shapes/`: `5` files / `27` tests passed in `2.92s` (`grow.test.ts` `13/13`, `alien-canopies.test.ts` `4/4`, `wasm.test.ts` `6/6`, `golden.test.ts` `1/1`, `grow-barrel.test.ts` `3/3`).
- `env -u CI pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`1/1` in `2.43s`, `bootClosure=54`).
- `node tools/check/src/cli.ts --skip-bundle-budget`: all repo checks passed.
- **Stage-1 (`a8b5469e5`):** `env -u CI pnpm check --strict --browser=none` passed (`pnpm check passed on a8b5469e5 in 116 s`, `repo checks`, `20/20` affected tasks, `@arcward/worldgen:test:node` `188 passed | 1 skipped (189)` / `1082 passed | 1 skipped (1083)`, `bundle-budget` passed).
- **Stage-2 (`bb1cae604` after merging `origin/main@73d5df69c`):** full `env -u CI pnpm check` passed (`pnpm check passed on bb1cae604 in 112 s`), including `@arcward/worldgen:test:browser` `23/23` files / `34/34` tests in `4.73s` (`growTree summary: mean=0.260 ms, max=0.383 ms` vs `20 ms` budget; `browser tests (full: @arcward/worldgen): passed in 6.0 s`), `repo checks` `24/24`, and post-build `bundle-budget`.
