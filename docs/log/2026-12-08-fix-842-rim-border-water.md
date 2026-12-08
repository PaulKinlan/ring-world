# 2026-12-08 — Include rim-straddling coarse/fine drainage border rows and guard +halfWidthM edges (#842)

- **Agent:** `[antigravity]` (`@render-terrain`)
- **Issue:** Closes #842
- **Branch:** `antigravity/fix-842-rim-border-water`

## Root causes

1. **Dropped rim-straddling border rows (`[-half, +half]` dead zones):**
   - `packages/worldgen/src/water/network/tree.ts` dropped coarse drainage cells whose span straddled `-half` or `+half` instead of including every overlapping cell (`u0 + cellM <= -half || u0 >= half`) and clamping `uSample` into `[-half, half]`. On `great`, this left a `3,082.24 km` rim dead zone with missing drainage coverage (and `0.256 km` on `small`, `0.144 km` on `bishop`).
   - `packages/worldgen/src/water/fine/sublattice.ts` similarly dropped rim-straddling sublattice border rows.
2. **Exact `+halfWidthM` aligned edge failures and non-finite inputs:**
   - Queries right on `+halfWidthM` (for instance on aligned `tuned` presets) landed in the out-of-range cell index in `sublattice.ts` (`cellIndexAt`, `resolveCoarseCell`, `fineSubLatticeAt`) and `carve.ts` (`fineCarveBlockAt`, `gatherFineCarves`).
   - Non-finite inputs needed explicit finite guards before indexing.

## Changes

- **`packages/worldgen/src/water/network/tree.ts`:** Included every rim-overlapping coarse cell (`if (u0 + cellM <= -half || u0 >= half) continue;`) and clamped `uSample` to `[-half, half]`.
- **`packages/worldgen/src/water/fine/sublattice.ts`:** Preserved rim-straddling sublattice border rows, added and exported shared `interiorRimU(u, halfWidthM)`, applied it in `cellIndexAt`, `resolveCoarseCell`, and `fineSubLatticeAt`, and added non-finite input guards.
- **`packages/worldgen/src/water/fine/carve.ts`:** Imported `interiorRimU`, added non-finite input guards in `fineCarveBlockAt`, and mapped `+halfWidthM` boundary queries in `fineCarveBlockAt` and `gatherFineCarves` (`bj1 = Math.floor(interiorRimU(uMax, half) / blockM)`).
- **`packages/worldgen/src/water/fine/fine.test.ts`:** Added `'covers rim-straddling coarse/fine border rows on great and aligned +halfWidthM edges (#842)'` testing rim strip coverage on `great`, aligned `tuned` `-halfWidthM` / `+halfWidthM` lookups, `gatherFineCarves`, and non-finite `null` guards.
- **`packages/worldgen/golden/1-dev/terrain.json`:** Updated with `GOLDEN_UPDATE=1` after restoring rim-straddling drainage cells on `small`, `bishop`, `orbital`, and `great` (`packages/worldgen/src/terrain/golden.test.ts` samples L8–L12 rim-border tiles; `packages/worldgen/src/water/network/golden.json` stayed untouched because its test coordinates sit well inside the interior).

## Verification & measurements

- **Rim gap verification (`run-probe.mjs`):**
  - `great`: `3,082.24 km -> 0 km` uncovered rim gap
  - `small`: `0.256 km -> 0 km`
  - `bishop`: `0.144 km -> 0 km`
  - `ALIGNED_TUNED_FIXED`: `{ blkNeg: true, blkPos: true, subNeg: true, subPos: true, resPos: true }`
- **Full check (`TURBO_SCM_BASE=origin/main pnpm check`, `9 successful, 9 total`, `1m4.405s`):**
  - `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
  - `biome check`: `@arcward/sim` `72`, `@arcward/worldgen` `133`, `@arcward/web` `154` files clean
  - `typecheck`: `@arcward/worldgen`, `@arcward/sim`, `@arcward/web` passed
  - `@arcward/worldgen:test`: `47 passed | 1 skipped (48)` files (`picture.test.ts` pre-existing skip), `213 passed | 1 skipped (214)` tests (including Node & Chromium `golden.test.ts` and `golden.browser.test.ts`)
  - `@arcward/sim:test`: `21 passed | 1 skipped (22)` files, `174 passed | 1 skipped (175)` tests
  - `@arcward/web:test`: `52 passed (52)` files / `301 passed (301)` tests + `vitest.copy.config.ts`: `17 passed (17)` files / `88 passed (88)` tests
- **Re-verified off-GPU checks before commit:**
  - `node tools/check/src/cli.ts`: passed
  - `pnpm --filter @arcward/worldgen exec biome check src/water/`: `Checked 28 files in 48ms. No fixes applied.`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json`: passed
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/fine/fine.test.ts src/water/network/golden.test.ts src/terrain/golden.test.ts`: `3 passed (3)` files, `20 passed (20)` tests (`fine.test.ts` L12 budgets: `orbital` cold `24.36 ms` / warm `2.48 ms`, `tuned` cold `31.17 ms` / warm `2.55 ms`, `great` cold `25.73 ms` / warm `2.11 ms` vs `4 ms` warm budget)
