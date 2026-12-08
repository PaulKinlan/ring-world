# 2026-12-08 — Task `worldgen-overview-plants` (#593): Plant cover overlay for the whole-ring overview map and arch

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #593 (`task`, `size-S`, `M3`, `wave-11`)
**Branch:** `antigravity/feat-593-overview-plants`

## Summary of implementation

Implemented the pure, deterministic Layer-4 plant-cover overlay library for `OverviewData` bands under `packages/worldgen/src/overview/plants/` (re-exported additively from `packages/worldgen/src/index.ts`) per `docs/tasks/worldgen-overview-plants.md`, wired directly against merged `#517` (`worldgen-tree-of-life`) and `#537` (`worldgen-ecology-grid`):

- **`palette.ts`:**
  - Canonical flag & tuning constants: `OVERVIEW_PLANTS_FLAG = 'overview-plants'`, `OVERVIEW_PLANT_MAX_BLEND = 0.78`, `OVERVIEW_PLANT_HALF_SAT = 0.45`, `OVERVIEW_TREE_BARK_WEIGHT = 0.15`, `OVERVIEW_TREE_CANOPY_GAIN = 1.0`, `OVERVIEW_GROUNDCOVER_CANOPY_GAIN = 0.55`, `OVERVIEW_PLANT_ALT_START_M = 1400`, `OVERVIEW_PLANT_ALT_END_M = 2100`, `OVERVIEW_PLANT_SHORE_MIN = 0.55`, `OVERVIEW_PLANT_SHORE_HEIGHT_M = 6`.
  - `buildOverviewPlantPalette(tree, grid, opts?)`: validates `ringKey`, slot `speciesIndex`/`id`, and option ranges (`Error` / `RangeError`); masks strictly terrestrial/wall `producer` slots (`habitat !== 'sea' && habitat !== 'air'`); blends tree leaf midpoints with `barkColour` by `barkWeight`, keeps groundcover leaf midpoints, and falls back to `sp.baseColour` when `sp.plant` is absent.
- **`apply.ts`:**
  - `createOverviewPlantSample()` and `sampleOverviewPlantColorInto(...)`: fail-closed validation (never mutating `out` on throw), exact `floorMod(sNorm, 1)` wrap and `[-1, 1]` clamp, shoreline (`0..6 m`) and treeline (`1400..2100 m`) tapers, rational cover curve `maxBlend * B / (B + halfSat)`, and stale-RGB reset whenever cover is `0`.
  - `applyOverviewPlants(base, target, grid, palette, waterLevelM, opts?)`: full fail-closed validation prior to writing any byte; preserves `base.albedo`, `target.heights`, water texels (`A === 255` or `height <= waterLevelM`), alpha bytes, and rows outside `dirtyRows`; uses one unified monotonic sliding 2-row ecology strip cache across all band sizes and `dirtyRows` slices (with exact `fx = ((x + 0.5) / width) * cols - 0.5`), guaranteeing bit-for-bit parity between 1-row `dirtyRows`, split bands, full maps, and per-texel `sampleOverviewPlantColorInto` with zero per-texel allocations.
- **`index.ts` & `packages/worldgen/src/index.ts`:** Barrel export and additive re-exports.
- **`plants.test.ts`:** 7 test suites wired directly against real `createEcologyGrid`, `sampleEcologyInto`, `applyCellDelta`, `setCellDamage`, and `stepEcologyGrid`: palette construction/validation, water/inland-water/alpha/treeline/base immutability, yellow-vs-red star-spectrum contrast & custom `ringClass`/`starClass`, monotonic producer deltas + real devastation stepping vs undamaged twin + fauna no-op, split-band byte equivalence + single-row `dirtyRows` parity + per-texel parity + seam wrap + idempotency, fail-closed zero-mutation error contract, locked compact deterministic checksum (`0c754070`), and full `16,384 × 32` timing benchmark.

## Verification & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/worldgen/src/overview/plants packages/worldgen/src/index.ts`: 5 files, 0 errors, 0 warnings
- `tsc --noEmit -p packages/worldgen/tsconfig.json`: PASS
- `@arcward/worldgen` `src/overview/` tests: **4/4** files, **21/21** tests PASS (`golden.test.ts` unchanged; `plants.test.ts` **7/7** PASS)
  - Locked compact `64×16` real-ecology tinted checksum: **`0c754070`**
  - Full `16,384 × 32` (`524,288` texels, `32` species, real `createEcologyGrid`): **median `15.74 ms`, p95 `16.24 ms`** (budget `< 40 ms`, 10× CI guard `400 ms`)
- Full `TURBO_SCM_BASE=origin/main pnpm check`: **9/9 Turbo tasks PASS** (`52.8 s`, `@arcward/worldgen`, `@arcward/sim`, `@arcward/web` typecheck, lint, Node + Chromium + copy-fallback tests).

## Note on skeleton flag

Pure deterministic Layer-4 worldgen library with no visible runtime change on its own (default `generateOverview` output and all M1/M1.5 overview goldens remain bit-for-bit unchanged). Live worker/arch integration behind `?flags=overview-plants` is scoped to the follow-up integration task per `docs/tasks/worldgen-overview-plants.md`.

## Left unfinished

None.
