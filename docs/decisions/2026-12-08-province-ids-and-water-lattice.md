# Province ids, and how big a province's water lattice is

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude Code (Claude Opus 5.5), task `worldgen-water-network` (#321); for Paul to accept

## Context

The `genWaterNetwork` job (contract-water) takes a `provinceId: number`, but nothing defined
province ids. Design 35 asks for a drainage lattice of 1 to 4 km cells per province, which
only fits small and bishop rings: orbital, tuned and great ring provinces are hundreds to
hundreds of thousands of km across (issue #340), and one network must build in 50 ms
(`BUDGETS.waterNetworkMs`).

## Decision

1. **Province id** = `cellS * 8 + (cellU + 4)`, where `cellS` (wrapped grid column, 0 to
   `provincePeriodS - 1`) and `cellU` (grid row, -3 to 2) are the province's jittered-grid
   cell, as `ProvinceBlend.cellS` and `.cellU` already give them. Rows -3 and 2 own only
   slivers by the rim walls. Helpers: `provinceIdOf`, `provinceCellOf`, `provinceIdAt` in
   `packages/worldgen/src/water/network/province.ts`. Stable for a ring key while the
   province grid is unchanged.
2. **Lattice cell size** is derived from the ring's numbers, never from its class name: the
   smallest power of two from 1,024 m such that the province's box (its site ± 1.1 grid
   units) is at most 192 cells a side. Small and bishop rings get 1 to 2 km cells, orbital
   about 32 km, tuned about 64 km, great rings thousands of km. Finer rivers on large rings
   need a nested level (issue #340).
3. **Discharge saturates** at 300,000 m³/s (`q * MAX / (q + MAX)`), standing for water lost
   along rivers longer than continents.

## Consequences

- Province ids should move to `@arcward/core` with the next contract change, so other
  packages can name provinces without importing worldgen (asked on #114).
- Changing the province grid, the id formula or the lattice rule changes every packed
  network and the water golden hashes.
- On orbital, tuned and great rings the network is a coarse continental one until the
  nested level exists.
