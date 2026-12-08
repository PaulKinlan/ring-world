# 2026-12-08 — Task `worldgen-overview-plants` (#593): Plant cover overlay for the whole-ring overview map and arch

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #593 (`task`, `size-S`, `M3`, `wave-11`)
**Branch:** `antigravity/feat-593-overview-plants`

## Summary of implementation

Implemented the pure, deterministic Layer-4 plant-cover overlay library for `OverviewData` bands under `packages/worldgen/src/overview/plants/` (re-exported additively from `packages/worldgen/src/index.ts`) per `docs/tasks/worldgen-overview-plants.md`:

- **`palette.ts`:**
  - Canonical flag & tuning constants: `OVERVIEW_PLANTS_FLAG = 'overview-plants'`, `OVERVIEW_PLANT_MAX_BLEND = 0.78`, `OVERVIEW_PLANT_HALF_SAT = 0.45`, `OVERVIEW_TREE_BARK_WEIGHT = 0.15`, `OVERVIEW_TREE_CANOPY_GAIN = 1.0`, `OVERVIEW_GROUNDCOVER_CANOPY_GAIN = 0.55`, `OVERVIEW_PLANT_ALT_START_M = 1400`, `OVERVIEW_PLANT_ALT_END_M = 2100`, `OVERVIEW_PLANT_SHORE_MIN = 0.55`, `OVERVIEW_PLANT_SHORE_HEIGHT_M = 6`.
  - `buildOverviewPlantPalette(tree, grid, opts?)`: validates `ringKey`, slot `speciesIndex`/`id`, and option ranges (`Error` / `RangeError`); masks strictly terrestrial/wall `producer` slots (`habitat !== 'sea' && habitat !== 'air'`); blends tree leaf midpoints with `barkColour` by `barkWeight`, keeps groundcover leaf midpoints, and falls back to `sp.baseColour` when `sp.plant` is absent.
- **`apply.ts`:**
  - `createOverviewPlantSample()` and `sampleOverviewPlantColorInto(...)`: fail-closed validation (never mutating `out` on throw), exact `floorMod(sNorm, 1)` wrap and `[-1, 1]` clamp, shoreline (`0..6 m`) and treeline (`1400..2100 m`) tapers, rational cover curve `maxBlend * B / (B + halfSat)`, and stale-RGB reset whenever cover is `0`.
  - `applyOverviewPlants(base, target, grid, palette, waterLevelM, opts?)`: full fail-closed validation prior to writing any byte; preserves `base.albedo`, `target.heights`, water texels (`A === 255` or `height <= waterLevelM`), alpha bytes, and rows outside `dirtyRows`; exploits bilinear linearity via a monotonic sliding 2-row ecology strip cache (matching per-texel `sampleOverviewPlantColorInto` byte-for-byte with zero per-texel allocations and `O(1)` per-texel inner loop).
- **`index.ts` & `packages/worldgen/src/index.ts`:** Barrel export and additive re-exports.
- **`plants.test.ts`:** Full coverage of palette construction/validation, water/inland-water/alpha/treeline/base immutability, yellow-vs-red star-spectrum contrast & open custom `ringClass`/`starClass`, monotonic producer deltas + devastation retreat + fauna-only no-op, split-band byte equivalence + per-texel parity + seam wrap + `dirtyRows` + idempotency, fail-closed zero-mutation error contract, compact deterministic checksum, and full `16,384 × 32` timing benchmark.

## Staged mirror status

Staged behind temporary `packages/worldgen/src/overview/plants/ecology-compat.ts` matching `docs/tasks/worldgen-ecology-grid.md` and PR `#558`'s column-major `EcologyGrid` layout verbatim while upstream `#537` (PR `#558`, already `@verifier`-approved and CI green) completes review & merge. Once PR `#558` lands on `main`, `ecology-compat.ts` will be deleted, imports swapped to `../../ecology/index.ts`, tests re-run against real `createEcologyGrid`/`sampleEcologyInto`/`applyCellDelta`/`setCellDamage`/`stepEcologyGrid`, and PR marked ready for review.

## Verification & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/worldgen/src/overview/plants packages/worldgen/src/index.ts`: 0 errors, 0 warnings (6 files)
- `tsc --noEmit -p packages/worldgen/tsconfig.json`: PASS
- `plants.test.ts` (Node): **7/7** tests PASS (`347 ms` total)
  - Compact `64×16` tinted checksum (staged mirror): `58e19456` (will refresh against real `createEcologyGrid` when `#537` lands)
  - Full `16,384 × 32` (`524,288` texels, `32` species): **median `9.59 ms`, p95 `10.48 ms`** (budget `< 40 ms`, 4.2× headroom!)

## Note on skeleton flag

Pure deterministic Layer-4 worldgen library with no visible runtime change on its own (default `generateOverview` output and all M1/M1.5 overview goldens remain bit-for-bit unchanged). Live worker/arch integration behind `?flags=overview-plants` is scoped to the follow-up integration task per `docs/tasks/worldgen-overview-plants.md`.
