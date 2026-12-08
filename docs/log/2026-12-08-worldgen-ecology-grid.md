# 2026-12-08 — `worldgen-ecology-grid` (#537)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix` swarm worker)
- **Branch:** `antigravity/feat-537-worldgen-ecology-grid`
- **Issue:** #537 (`docs/tasks/worldgen-ecology-grid.md`, wave 10, M3)
- **Upstream dependency:** #517 (`worldgen-tree-of-life`, PR #499 — still open at time of draft PR; staged with an isolated structural mirror in `packages/worldgen/src/ecology/tree-compat.ts` matching PR #499's exact types so this stays Draft until #517 merges and we swap to `../life/tree-of-life/index.ts`).

## What was built

Implemented the coarse ring-wide fixed-point ecology grid, seasonal forcing, trophic food-web kernel, and binary state codec inside `packages/worldgen/src/ecology/**` (re-exported additively from `packages/worldgen/src/index.ts`):

- `layout.ts`: `ECOLOGY_FLAG` (`'ecology'`), `ECOLOGY_MAX_SPECIES = 32`, `ECOLOGY_Q_MAX = 65_535`, `ECOLOGY_DEFAULT_STEP_GAME_S = 60`, `ECOLOGY_DEFAULT_MAX_CELLS = 65_536`, `ECOLOGY_DEFAULT_WARMUP_STEPS = 16`, and `computeEcologyLayout(spec, speciesCount, opts)` choosing `cols × rows <= maxCells` with aspect ratio matching `spec.circumferenceM / spec.widthM` (`rows >= 4`, `cols >= 16`).
- `season.ts`: `deriveSeasonCycle(spec)` + `evalSeasonForcing(cycle, stepIndex, stepGameS)` using `@arcward/detmath` only across all three `RingSpec.light` families (`orbital`, `squares`, `artificial`).
- `food-web.ts`: `buildFoodWeb(tree, opts)` selecting up to 32 species round-robin across ecological roles with flat typed-array views (`roleIds`, `growthRateQ16`, `mortalityRateQ16`, `migrationRateQ16`, `carryingScaleQ16`, `linkConsumer`, `linkResource`, `linkIntakeQ16`, `linkEfficiencyQ16`).
- `grid.ts`: Column-major `Uint16Array` double-buffered `EcologyGrid`, `createEcologyGrid`, pure 32-bit integer `stepEcologyCols(grid, startCol, colCount, opts)` (exact symmetric orthogonal flux migration with toroidal `s` wrap and clamped rim walls, sliding 3-column seasonal `dynSuit` cache, hoisted per-species/per-link rates, logistic producer/filter-feeder growth, trophic links, scavenger/decomposer mortality recycling, and slow damage recovery), `commitEcologyStep`, `stepEcologyGrid`, `applyCellDelta`, `setCellDamage`, `sampleEcologyInto`, and `totalSpeciesMass`.
- `codec.ts`: Versioned little-endian binary state codec (`ECOLOGY_CODEC_MAGIC = 0x4c4f4345`, `ECOLOGY_CODEC_VERSION = 1`) with header validation (`magic`, `version`, `cols`, `rows`, `speciesCount`, `ringKeyChecksum`, `stepIndex`, exact byte length) before touching `target`.
- `tree-compat.ts`: Temporary structural mirror of `TreeOfLife` / `Species` / `provinceAssemblage` from PR #499; to be deleted and replaced with direct imports from `../life/tree-of-life/index.ts` once #517 lands on `main`.
- `ecology.test.ts`: 10 test suites covering layout sizing (including great-ring `163_840` ceiling -> `9613×16 = 153_808`), determinism & uneven column-slice equivalence across `s = 0`, exact `bigint` pure-migration mass conservation across `col = 0` & rim walls, bounds/damage/trophic dynamics, seasonal forcing & migration drift without mutating `tree`, `applyCellDelta`/`sampleEcologyInto` wrap/clamp/bilinear behavior, codec round-trip & corruption rejection, locked golden checksums (`step0 = 4c8d2fdf`, `step24 = b47103b0`), and full-size great-ring step timing.

## Measurements

Taken on Apple Silicon (Node v25.3.0, Vitest 5.1.0, `--project node`, 7 timed steps after 2 warmup steps):

| Metric | Target (`docs/tasks/worldgen-ecology-grid.md`) | Measured |
| --- | --- | --- |
| Full-size great-ring grid (`amber-hollow`, `maxCells = 65_536`, 30 species) | `<= 65_536` cells, `<= 32` species | `6538 × 8 = 52,304` cells × 30 species |
| Raw abundance buffer size (`current`) | `<= 4.2 MiB` | `2.99 MiB` (`3,138,240` bytes) |
| Full-ring step duration (pre-optimization) | `< 200 ms` median | `213.8 ms` median, `220.2 ms` p95 |
| Full-ring step duration (after 3-col sliding `dynSuit` cache + hoisted rates) | `< 200 ms` median | **`93.0 ms` median, `98.6 ms` p95** |
| Golden checksum (`small/amber-hollow`, 128 cells, 12 sp, `warmupSteps = 8`) | Deterministic | `step0 = 4c8d2fdf`, `step24 = b47103b0` |

## Checks run

- `node tools/check/src/cli.ts` — passed (zero forbidden `Math.*` / `**` / cross-layer imports).
- `pnpm --filter @arcward/worldgen typecheck` — passed.
- `pnpm --filter @arcward/worldgen lint` — passed.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/ecology/ecology.test.ts` — 10/10 passed.
- `TURBO_SCM_BASE=origin/main pnpm check` — passed (full affected workspace check; all existing worldgen goldens unchanged).

## What remains before marking Ready

1. Wait for `#517` (`worldgen-tree-of-life`, PR #499) to merge to `main`.
2. Merge `origin/main`, delete `packages/worldgen/src/ecology/tree-compat.ts`, switch `food-web.ts` / `grid.ts` / `ecology.test.ts` to import directly from `../life/tree-of-life/index.ts` (and test with real `buildTreeOfLife(ctx)`), re-lock golden hashes if needed, re-run `pnpm check`, and mark Ready for review.
