# 2026-12-08 — Fix #843: Select highest wet lake surface on coarse multi-province overlap

**Tool / model:** Antigravity (`render-terrain`, `hydrogen-l-tf-xhigh`)
**Issue:** #843 (`bug`, `size-S`, `found`)
**Branch:** `antigravity/fix-843-coarse-lake-level`

## Root cause

In `packages/worldgen/src/water/carve/valley.ts`, `carveInSet` handles wet lake surface resolution differently between the nested fine-lattice (`fg`) path and the coarse province (`!fg`) path:

- Fine (`valley.ts:763`): keeps the highest wet overlapping lake surface (`Number.isNaN(lakeWetLevel) || level > lakeWetLevel`).
- Coarse (`valley.ts:806`): checked only `Number.isNaN(lakeWetLevel)`, locking `lakeWetLevel` to whichever province happened to appear first in `set.provinces` (`pi = 0`), even when a subsequent overlapping province wet lake had a higher `levelM`.

Across `amber-hollow` `small` and `bishop` border probes, this produced mismatched `info.surfaceM` values depending on province ordering (`41 / 43,470` probed points on `small`, `14 / 17,490` on `bishop`).

## Changes

- `packages/worldgen/src/water/carve/valley.ts`:
  - Updated the coarse `!fg` wet-lake condition (`(Number.isNaN(lakeWetLevel) || level > lakeWetLevel)`) to match the fine `fg` path.
- `packages/worldgen/src/water/carve/carve.test.ts`:
  - Added `'selects the highest wet lake surface regardless of province order on coarse rings (#843)'` verifying both `[lowLake, highLake]` and `[highLake, lowLake]` orders return `WATER_KIND_IDS.lake` and `surfaceM === 120`.

## Checks & measurements

- `pnpm --filter @arcward/worldgen exec biome check --write src/water/carve/`: `Checked 7 files in 38ms. No fixes applied.`
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/carve/carve.test.ts`: `1 passed (1)` file, `9 passed (9)` tests (`2.33s`).
- `TURBO_SCM_BASE=origin/main pnpm check` (`9 successful, 9 total`, `52.778s`):
  - `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
  - `@arcward/worldgen:lint` (`133` files), `@arcward/sim:lint` (`72` files), `@arcward/web:lint` (`154` files): `0` fixes.
  - `@arcward/worldgen:typecheck`, `@arcward/sim:typecheck`, `@arcward/web:typecheck`: passed.
  - `@arcward/worldgen:test`: `47 passed | 1 skipped (48)` files, `213 passed | 1 skipped (214)` tests (pre-existing skip in `src/overview/picture.test.ts`).
  - `@arcward/sim:test`: `21 passed | 1 skipped (22)` files, `174 passed | 1 skipped (175)` tests.
  - `@arcward/web:test`: `52 passed (52)` files / `301 passed (301)` tests + `vitest.copy.config.ts` `17 passed (17)` files / `88 passed (88)` tests.
