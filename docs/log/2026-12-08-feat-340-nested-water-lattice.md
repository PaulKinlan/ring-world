# Session log: feat #340 (nested 1–4 km fine water drainage lattice for large rings)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Date:** 2026-12-08
- **Issue:** #340 (`enhancement`, `found`, `size-L`)
- **Branch:** `antigravity/feat-340-nested-water-lattice`

## Problem

On `small` and `bishop` rings, `latticeCellM(ctx)` produces 1–2 km province drainage cells
directly inside `BUDGETS.waterNetworkMs` (50 ms). On `orbital` (`32,768 m`), `tuned`
(`65,536 m`), and `great` (`8,388,608 m`) rings, capping the province lattice at 192 cells a
side makes the province network a coarse continental scale, leaving 32 km to 8,388 km gaps
without walkable-scale rivers or tributaries.

## Design & Changes

1. **Recursive nested fine lattice (`packages/worldgen/src/water/fine/sublattice.ts`, `index.ts`):**
   - `needsFineLattice(ctx)` is `false` on `small` and `bishop` (`latticeCellM <= 4,096 m`,
     leaving them 100% untouched) and `true` on `orbital`, `tuned`, and `great`.
   - `subDivForCellM(parentCellM)` subdivides coarse cells recursively in power-of-two steps
     (`8..16` per axis) until every leaf cell is `1–4 km`:
     - `orbital` (`32,768 m`): 1 level (`8x8 = 64` cells) -> `4,096 m`.
     - `tuned` (`65,536 m`): 1 level (`16x16 = 256` cells) -> `4,096 m`.
     - `great` (`8,388,608 m`): 3 levels (`16x16` -> `524,288 m` -> `16x16` -> `32,768 m` ->
       `8x8` -> `4,096 m`).
   - Uniform `LatticeGrid` abstraction covers depth-0 `WaterNetwork` (`networkAsGrid`, built
     via `buildTree` + `finishTree` in `cachedRootGrid` to retain exact `qPerennial`) and
     nested `SubLattice` grids identically.
   - **Canonical cell-boundary crossings (`internalCrossing`, `cellCrossings`):**
     - Adjacent cells `fromIdx -> toIdx` share exact canonical boundary positions (shared edge
       midpoint for cardinal neighbours, shared corner for diagonal neighbours), monotonic
       float32 midpoint levels (`levelM[to] <= heightM <= levelM[from]`), discharge, exact
       fractional perennial discharge (`perennialM3s`), and ephemeral state (including PR #425's
       `Crossing.ephemeral` and `outflowPerennialDischarge`).
     - Parent-level crossings (including province border crossings) are inherited recursively
       down to the leaf cells, so adjacent provinces meet bit for bit at the same `(sM, uM,
       heightM, dischargeM3s, perennialM3s, ephemeral)`.
     - Coarse lake cells seed flat sub-cell lake surfaces at `parentLakeH` (inheriting parent
       lake flags such as `LAKE_CLOSED | LAKE_SALTY`, and keeping deep lake-bed sub-cells below
       `SEA_LEVEL_M` as lake rather than sea) while islands and shores drain into them; coarse
       sea cells seed sea outlets at `SEA_LEVEL_M` (with a fast path for pure-sea blocks with
       no crossings).
   - Pure deterministic arithmetic only (no `Math.sin/cos/pow/etc.`; `hash2`/`toUnit`,
     `@arcward/detmath`, integer cell indices, float32 topological level pass).
   - LRU-cached per `RingContext` (`cachedRootGrid`, `cachedSubLattice`).
2. **Fine carving & `valley.ts` wiring (`packages/worldgen/src/water/fine/carve.ts`, `packages/worldgen/src/water/carve/prepare.ts`, `packages/worldgen/src/water/carve/valley.ts`):**
   - `prepareSubLattice` converts a leaf `SubLattice` into a `ProvinceCarve` with a 1-cell CSR
     segment halo (`bucketPad = 1`, `(nx + 2) x (ny + 2)` buckets covering `[-1..nx] x [-1..ny]`)
     and ray-clamped exterior province-border overhangs (`<= 0.25 * cellM`) so river reach is
     preserved seamlessly across leaf edges, diagonal crossing quadrants, and province borders.
   - Zero-allocation numeric-key LRU cache (`MAX_FINE_CARVE_BLOCKS = 2048`) and
     `gatherFineCarves` populate a reusable `FineCarveGrid` so `carveInSet` checks only the 1–4
     blocks whose 1-cell halo overlaps `(sAbs, u)` in O(1) time (eliminating O(N) block scans
     on coarse L12 tiles).
   - Cross-block `2x2` fine lake stencil in `valley.ts` shares lake identity `(level, dry)`
     across block edges, 4-block corners, and the `s = 0` wrap seam using ring-global periodic
     shoreline noise (`valueNoise2Periodic`), preventing artificial interior shores inside
     multi-block lakes.
   - Wired into `gatherRegion` in `packages/worldgen/src/water/carve/valley.ts` gated by
     `needsFineLattice(ctx)` (zero change on `small` / `bishop`).
3. **Golden updates (plan section 3):**
   - Updated `packages/worldgen/golden/1-dev/terrain.json` and
     `packages/worldgen/src/life/placement/golden-data.json` (`gen = 1-dev`): `small` and
     `bishop` entries are unchanged bit for bit; `orbital`, `tuned`, and `great` entries
     updated because those presets now carve walkable `2 km` rivers, tributaries, and lakes
     instead of coarse `32–8,388 km` segments alone. `water/network/golden.json`,
     `overview/golden.json`, `climate/golden.json`, and `life/shapes/golden.json` are
     unchanged.
4. **Docs & Tests:**
   - Updated `docs/design/35-water.md` ("As built" note for nested fine lattice).
   - Added `packages/worldgen/src/water/fine/fine.test.ts` (17 tests covering scale schedule,
     tree/monotonicity invariants across `orbital`/`tuned`/`great`, cardinal/diagonal/wrap/
     province-border crossing agreement, ephemeral inflows in wet cells, fractional perennial
     discharge accounting across mixed inflows & recursive levels, inherited closed salty lake
     flags, cross-block multi-block lake stencils across 2-block edges and 4-block corners,
     1-cell CSR segment halos across diagonal crossing quadrants, end-to-end `waterAt` + L0
     `generateTile` agreement, determinism after cache clear, leaf budgets, and cold/warm L12
     tile generation).

## Measurements

Run locally on `darwin-arm64` (Node + Chromium):

- **Nested leaf refinement (Node, `fine.test.ts`, budget `50 ms`):**
  - `orbital` (depth 1, `4,096 m` leaf): `0.14 ms/leaf`, cached lookup `0.240 us`
  - `tuned` (depth 1, `4,096 m` leaf): `0.47 ms/leaf`, cached lookup `0.150 us`
  - `great` (depth 3, `4,096 m` leaf): `1.12 ms/leaf`, cached lookup `0.141 us`
- **Cold & warm L12 tile generation (Node, `fine.test.ts`, budget `4 ms` warm / `50 ms` network):**
  - `orbital`: `cold = 26.27 ms` (incl. ~19 ms depth-0 province network + 100 fine leaves),
    `warm = 4.08 ms` (down from 86 ms cold / 8 ms warm before `8x8` leaf + O(1) `FineCarveGrid`)
  - `tuned`: `cold = 33.13 ms`, `warm = 3.94 ms`
  - `great`: `cold = 21.51 ms` (incl. ~19 ms depth-0 + 100 fine leaves with pure-sea fast path),
    `warm = 3.28 ms`
- **Water carving & `waterAt` in Chromium (`src/water/carve/perf.browser.test.ts`, parallel runner):**
  - `great`: `waterAt = 1.687 us` (budget `2 us`), carved L0 tile `8.232 ms` (uncarved baseline
    `6.218 ms`), network + carve prep `21.6 ms` (budget `50 ms`)
  - `small`: `waterAt = 1.691 us`, carved L0 tile `8.015 ms` (uncarved `6.773 ms`)
  - `bishop`: `waterAt = 1.637 us`, carved L0 tile `7.721 ms` (uncarved `6.660 ms`)
- **Terrain tile & `heightAt` in Chromium (`src/terrain/perf.browser.test.ts`, parallel runner):**
  - `generateTile`: `great` `L0 = 7.882 ms, L6 = 5.640 ms`; `orbital` `L0 = 8.189 ms, L6 = 5.408 ms`;
    `tuned` `L0 = 7.816 ms, L6 = 5.252 ms`; `small` `L0 = 7.328 ms, L6 = 5.143 ms`
  - `heightAt` on `great` (15,000 samples across 18,240 km): `2.630 us/call` (budget `5 us`)
- **`@arcward/tool-bench` visual reference baseline comparison (`tuned` preset, 4 views):**
  - `6/6` files, `25/25` passed within tolerance (`7.59 s`).
