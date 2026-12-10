# 2026-12-10 — Eliminate Wasted Province Tree Builds & L12 Cache Thrashing in `gatherRegion`

- **Author:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-worldgen-gather-region-bounds` (off `origin/main` `26497bcdf`)
- **Scope (`4` files):**
  - `packages/worldgen/src/water/network/tree.ts`
  - `packages/worldgen/src/water/carve/valley.ts`
  - `packages/worldgen/src/water/carve/gather-bounds.test.ts`
  - `docs/log/2026-12-10-perf-worldgen-gather-region-bounds.md`

## Root Cause of the `130–230 ms/tile` `small` Ring L12 Spike

Profiling `generateTile` on the `small` ring preset (`circ = 31,457 km`, `halfW = 160 km`, `!needsFineLattice`) revealed that L12 tiles (`262 km × 262 km`) spent `132–418 ms/tile` inside `gatherRegion` (`packages/worldgen/src/water/carve/valley.ts`), even on warm repeated sweeps (`126.6 ms/tile` warm across 10 tiles!):

1. **Zero ring-wide `u` early-exit (`valley.ts:167-168`):** `gatherRegion` clamped `uMid` into `[-halfWidthM, +halfWidthM]` without rejecting regions outside the ring width (unlike `gatherFineCarves`, which already checked `uMin > uMax`). Every off-ring L12 tile (`tu = -2, +1, +2`) built ~24 full drainage networks (`~158–346 ms`) only to discard all 24 afterward (`provs = 0`).
2. **Eager `provinceCarve(ctx, id)` before lattice-box check (`valley.ts:228-241`):** For every Voronoi candidate in `candIds`, `gatherRegion` called `provinceCarve(ctx, id)` (`~5.5 ms` each) *before* checking the 4 lattice-box overlap inequalities (`originS`, `originU`, `nx`, `ny`, `cellM`, `spanS`). Across 20 L12 tiles, this wasted **80%** of province builds on `small` (`719 / 897`; **52%** even on strictly in-ring L12 tiles) and **70%** on `bishop` (`334 / 474`), and overflowed `MAX_PREPARED = 192` so warm L12 sweeps thrashed the LRU cache on every pass.

## What Changed

1. **`packages/worldgen/src/water/network/tree.ts`:** Extracted zero-allocation `provinceLatticeBoundsInto(ctx, provinceId, out)` as the single source of truth for `{ originS, originU, nx, ny, cellM, spanS }` (O(1) arithmetic, ~10 ns, no drainage tree build), used by both `buildTreeImpl` and `gatherRegion`.
2. **`packages/worldgen/src/water/carve/valley.ts`:**
   - Added an exact O(1) ring-wide `u` fast-exit in `gatherRegion` (`Math.floor((u1 - minOriginU) / cM) < -1 || u0 >= maxEndU + cM`, matching every province's guaranteed `[floor(-half / cM) * cM, ceil(half / cM) * cM]` band) before scanning Voronoi sites.
   - Pre-filtered `candIds` with `provinceLatticeBoundsInto` using the exact same 4 overlap inequalities *before* calling `provinceCarve(ctx, id)`.
3. **`packages/worldgen/src/water/carve/gather-bounds.test.ts`:**
   - Bit-exact `Object.is` verification that `provinceLatticeBoundsInto` matches built `ProvinceCarve` bounds across all province rows on `small` & `bishop` rings, plus verification of the ring-wide `u` invariant.
   - Exact sorted province-ID parity vs the unpruned reference across L0, L8, L10, L12, wrap seams (`s = 0`), rim edges (`u = ±half`), and off-ring regions.
   - Cold off-ring zero-build check and warm 10-tile `small` L12 `generateTile` Rule-9 `measureBudget`.

## Measurements & Verification

- **Off-ring L12 `gatherRegion` (20 tiles, cold cache, `small`):** `~3,500–4,500 ms` -> **`0.0041–0.0142 ms`** (`0.0026–0.0128 ms` norm across 5 repeats, `0` province builds).
- **Warm 10-tile mixed `small` L12 `generateTile` sweep (`tu ∈ [-2..2]`):** `126.63 ms/tile` (cache thrashing) -> **`0.901–1.031 ms/tile`** at `factor=1.00` (`~123x–140x` speedup!).
- **Wasted province builds eliminated:** `80%` on mixed `small` L12 (`52%` on strictly in-ring `small` L12), `70%` on mixed `bishop` L12 (`35%` in-ring), `40%` on `small` L10.
- **Goldens & Existing Suites:**
  - `packages/worldgen/src/terrain/golden.test.ts` (20 tiles/preset): PASS 100% unchanged.
  - `packages/worldgen/src/water/carve/carve.test.ts` (`10/10`) & `water/network/network.test.ts` (`21/21`): PASS.
  - `packages/worldgen/src/water/carve/gather-bounds.test.ts --repeats 5` (`3/3` ×5): PASS.
  - `pnpm check --browser=none`: PASS in `70 s` (`14/14` Turbo tasks across `@arcward/worldgen`, `@arcward/sim`, `@arcward/web`, `@arcward/collector`, `17/17` repo checks, `@arcward/web` `270/270` node files / `1,536/1,536` tests).
  - Full `pnpm check` on `[chromium-slot]` (latest `origin/main` merged in, `pnpm install --frozen-lockfile --prefer-offline` first): **`pnpm check passed on 7c86ef978 in 29 s`** (`18/18` repo checks `2.3 s`, `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests in `4.9 s`**, `@arcward/web:test:node` `270/270` / `1,536/1,536`).
