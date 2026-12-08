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
     (`8..16` per axis, uniform `16x16 = 256` cells on orbital/tuned/great) until every leaf
     cell is `1–4 km`:
     - `orbital` (`32,768 m`): 1 level (`16x16 = 256` cells) -> `2,048 m`.
     - `tuned` (`65,536 m`): 1 level (`16x16 = 256` cells) -> `4,096 m`.
     - `great` (`8,388,608 m`): 3 levels (`16x16` -> `524,288 m` -> `32,768 m` -> `2,048 m`).
   - Uniform `LatticeGrid` abstraction covers depth-0 `WaterNetwork` (`networkAsGrid`) and
     nested `SubLattice` grids identically.
   - **Canonical cell-boundary crossings (`internalCrossing`, `cellCrossings`):**
     - Adjacent cells `fromIdx -> toIdx` share exact canonical boundary positions (shared edge
       midpoint for cardinal neighbours, shared corner for diagonal neighbours), monotonic
       float32 midpoint levels (`levelM[to] <= heightM <= levelM[from]`), discharge, and
       ephemeral state (including PR #425's `Crossing.ephemeral`).
     - Parent-level crossings (including province border crossings) are inherited recursively
       down to the `2 km` leaves, so adjacent provinces meet bit for bit at the same `(sM, uM,
       heightM, dischargeM3s, ephemeral)`.
     - Coarse lake cells seed flat sub-cell lake surfaces at `parentLakeH` while islands and
       shores drain into them; coarse sea cells seed sea outlets at `SEA_LEVEL_M` while
       coastlines drain into them.
   - Pure deterministic arithmetic only (no `Math.sin/cos/pow/etc.`; `hash2`/`toUnit`,
     `@arcward/detmath`, integer cell indices, float32 topological level pass).
   - LRU-cached per `RingContext` (`cachedRootGrid`, `cachedSubLattice`).
2. **Fine carving & `valley.ts` wiring (`packages/worldgen/src/water/fine/carve.ts`, `packages/worldgen/src/water/carve/valley.ts`):**
   - `prepareSubLattice` converts a leaf `SubLattice` into the exact same `ProvinceCarve`
     structure-of-arrays (segments, CSR buckets, lakes, gullies) used by `carveInSet`.
   - Zero-allocation numeric-key LRU cache (`MAX_FINE_CARVE_BLOCKS = 2048`) and
     `gatherFineCarves` collect leaf blocks overlapping any tile or point query in canonical
     block order (wrapping cleanly across `s = 0` since leaf block edges divide
     `CIRC_QUANTUM_M = 262,144 m` evenly).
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
   - Added `packages/worldgen/src/water/fine/fine.test.ts` (11 tests covering scale schedule,
     tree/monotonicity invariants across `orbital`/`tuned`/`great`, cardinal/diagonal/wrap/
     province-border crossing agreement, end-to-end `waterAt` + L0 `generateTile` agreement,
     determinism after cache clear, and budgets).

## Measurements

Run locally on `darwin-arm64` (Node + Chromium):

- **Nested leaf refinement (Node, `fine.test.ts`, budget `50 ms`):**
  - `orbital` (depth 1, `2,048 m` leaf): `0.53 ms/leaf`, cached lookup `0.195 us`
  - `tuned` (depth 1, `4,096 m` leaf): `0.45 ms/leaf`, cached lookup `0.120 us`
  - `great` (depth 3, `2,048 m` leaf): `1.24 ms/leaf`, cached lookup `0.157 us`
- **Water carving & `waterAt` in Chromium (`src/water/carve/perf.browser.test.ts`):**
  - `great`: `waterAt = 0.326 us` (budget `2 us`), carved L0 tile `1.824 ms` (budget `4 ms`),
    network + carve prep `15.6 ms` (budget `50 ms`)
  - `small`: `waterAt = 0.432 us`, carved L0 tile `2.342 ms`
  - `bishop`: `waterAt = 0.400 us`, carved L0 tile `2.030 ms`
- **Terrain tile & `heightAt` in Chromium (`src/terrain/perf.browser.test.ts`):**
  - `generateTile` (budget `4 ms`): `great` `L0 = 1.917 ms, L6 = 1.567 ms`; `orbital`
    `L0 = 1.952 ms, L6 = 1.567 ms`; `tuned` `L0 = 1.774 ms, L6 = 1.548 ms`; `small`
    `L0 = 1.887 ms, L6 = 1.540 ms`
  - `heightAt` on `great` (15,000 samples across 18,240 km): `1.015 us/call` (budget `5 us`)
- **`@arcward/tool-bench` visual reference baseline comparison (`tuned` preset, 4 views):**
  - `6/6` files, `25/25` passed within tolerance (`7.66 s`).
