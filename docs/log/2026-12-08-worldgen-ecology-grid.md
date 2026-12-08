# 2026-12-08 — `worldgen-ecology-grid` (#537)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix` swarm worker)
- **Branch:** `antigravity/feat-537-worldgen-ecology-grid`
- **Issue:** #537 (`docs/tasks/worldgen-ecology-grid.md`, wave 10, M3)
- **Upstream dependency:** #517 (`worldgen-tree-of-life`, PR #499 — merged; temporary mirror `tree-compat.ts` deleted and all imports wired directly to `../life/tree-of-life/index.ts`, plus PR #550 spec updates for `inStep` and `computeEcologyConfigHash`).

## What was built

Implemented the coarse ring-wide fixed-point ecology grid, seasonal forcing, trophic food-web kernel, and binary state codec strictly inside `packages/worldgen/src/ecology/**` (re-exported additively from `packages/worldgen/src/index.ts`):

- `layout.ts`: `ECOLOGY_FLAG` (`'ecology'`), `ECOLOGY_MAX_SPECIES = 32`, `ECOLOGY_Q_MAX = 65_535`, `ECOLOGY_DEFAULT_STEP_GAME_S = 60`, `ECOLOGY_DEFAULT_MAX_CELLS = 65_536`, `ECOLOGY_DEFAULT_WARMUP_STEPS = 16`, and `computeEcologyLayout(circumferenceM, widthM, speciesCount, opts)` choosing `cols × rows <= maxCells` with aspect ratio matching `circumferenceM / widthM` (`rows >= 2`, `cols >= 4`).
- `season.ts`: `deriveSeasonCycle(spec)` + `evalSeasonForcing(cycle, stepIndex, stepGameS)` using `@arcward/detmath` only across all three `RingSpec.light` families (`orbital`, `squares`, `artificial`).
- `food-web.ts`: `buildFoodWeb(tree, opts)` consuming `TreeOfLife` / `Species` / `EcologicalRole` / `Habitat` directly from `../life/tree-of-life/index.ts`, selecting up to 32 species round-robin across ecological roles with flat typed-array views (`roleIds`, `growthRateQ16`, `mortalityRateQ16`, `migrationRateQ16`, `carryingScaleQ16`, `linkConsumer`, `linkResource`, `linkIntakeQ16`, `linkEfficiencyQ16`).
- `grid.ts`: Column-major `Uint16Array` double-buffered `EcologyGrid` (with `inStep: boolean` and immutable 64-bit `configHash: bigint`), `createEcologyGrid` (consuming real `provinceAssemblage` from `../life/tree-of-life/index.ts`), pure 32-bit integer `stepEcologyCols(grid, startCol, colCount, opts)` (exact symmetric orthogonal flux migration with toroidal `s` wrap and clamped rim walls, zero-alloc index-loop 3-column sliding seasonal `dynSuit` cache, hoisted per-species/per-link rates, logistic producer/filter-feeder growth, trophic links, scavenger/decomposer mortality recycling, and slow damage recovery), `commitEcologyStep`, `stepEcologyGrid`, step-boundary-guarded `applyCellDelta` and `setCellDamage`, `sampleEcologyInto`, and `totalSpeciesMass`.
- `codec.ts`: `computeEcologyConfigHash(grid)` (64-bit FNV-1a over `ringKey`, `layout`, `stepGameS`, `season`, and `foodWeb` species & links) and versioned little-endian binary state codec (`ECOLOGY_CODEC_MAGIC = 0x4c4f4345`, `ECOLOGY_CODEC_VERSION = 1`, 32-byte header) validating `target.inStep === false`, `magic`, `version`, `cols`, `rows`, `speciesCount`, `configHash`, and exact byte length before mutating `target`.
- `ecology.test.ts`: 10 test suites using real `generateTreeOfLife(spec)` covering layout sizing (including great-ring `163_840` ceiling -> `9613×16 = 153_808`), determinism & uneven column-slice equivalence across `s = 0`, exact `bigint` pure-migration mass conservation across `col = 0` & rim walls, bounds/damage/trophic coupling, seasonal forcing & migration drift without mutating `tree`, `applyCellDelta`/`setCellDamage`/`sampleEcologyInto` wrap/clamp/bilinear & mid-step `inStep` guard behavior, codec round-trip & corruption/`configHash`/`inStep` rejection, locked golden checksums (`step0 = dc5652d1`, `step24 = 8943166d`), and full-size great-ring step timing.

## Measurements

Taken on Apple Silicon (Node v25.3.0, Vitest 5.1.0, `--project node`, 7 timed steps after 2 warmup steps, real `generateTreeOfLife(spec)` with 32 species):

| Metric | Target (`docs/tasks/worldgen-ecology-grid.md`) | Measured |
| --- | --- | --- |
| Full-size great-ring grid (`amber-hollow`, `maxCells = 65_536`, 32 species) | `<= 65_536` cells, `<= 32` species | `6538 × 8 = 52,304` cells × 32 species |
| Raw abundance buffer size (`current`) | `<= 4.2 MiB` | `3.19 MiB` (`3,347,456` bytes) |
| Full-ring step duration (real `TreeOfLife`, 32 species) | `< 200 ms` median | **`71.8 ms` median, `77.1 ms` p95** |
| Golden checksum (`small/amber-hollow`, real `TreeOfLife`, 128 cells, 12 sp, `warmupSteps = 8`) | Deterministic | `step0 = dc5652d1`, `step24 = 8943166d` |

## Checks run

- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/worldgen typecheck` — passed.
- `pnpm --filter @arcward/worldgen lint` — passed (`0` issues).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/ecology/ecology.test.ts` — 10/10 passed.
- `TURBO_SCM_BASE=origin/main pnpm check` — passed across all affected packages (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`).
