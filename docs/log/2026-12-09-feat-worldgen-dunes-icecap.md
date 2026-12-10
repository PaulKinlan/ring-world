# 2026-12-09 — Pluggable World Generators: `desert-dunes-v1` & `glacial-icecap-v1` (`#2219`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

Expanded Arcward's pluggable `WorldGenerator` catalog from 9 to **11 distinct built-in terrains** (`alpine-fjord-v1`, `archipelago-v1`, `canyon-rift-v1`, `coral-atoll-v1`, `desert-dunes-v1`, `glacial-icecap-v1`, `oneill-banded-v1`, `oneill-habitat-v1`, `ring-v1`, `terraced-garden-v1`, `volcanic-caldera-v1`), strictly inside `packages/worldgen/src/generators/**` (zero `packages/core` or `pnpm-lock.yaml` edits; 100% pure `@arcward/detmath` + `@arcward/noise`, `workerd`-safe, seam-free `C` wrap, supporting both `rim` and `caps` geometries):

1. **`packages/worldgen/src/generators/desert-dunes-v1.ts` (`desertDunesV1Generator`):**
   - Wind-sculpted asymmetric barchan & star sand-dune ergs (gentle `0..0.72` windward climb + steep `0.72..1.0` leeward slip-face), carved flat-topped sandstone yardang mesas, and sunken emerald desert oasis pools rimmed by lush palm-fringe grass (`<= 10% R` on closed cylinders).
2. **`packages/worldgen/src/generators/glacial-icecap-v1.ts` (`glacialIcecapV1Generator`):**
   - Sweeping polar ice-dome plateaus, dramatic dark-granite nunatak peaks piercing through the ice sheet, deep meltwater glacial outlet valleys, and fractured coastal ice-shelf bays (pairing directly with alpine snow-sastrugi & `?flags=alpine-spindrift`).
3. **Registration & Tests (`registry.ts`, `public.ts`, `dunes-icecap.test.ts`):**
   - Registered both in `worldGeneratorStore` and exported via `public.ts`.
   - Verified all 11 built-in generators, live `heightAt`/`generateTile` dispatch, oasis pools, granite nunataks, exact `s = 0 / C` tile wrap, tile-vs-pointwise parity, closed-cylinder scaling, `generateOverview`, `groundFor` capsule sweeps, and Rule-9 L0 tile timing budgets.

## Measurements

- **`desert-dunes-v1` L0 tile (`measureBudget`, 3 rounds + 1 warmup, `factor = 1.00`):** **`7.53 ms`** (real budget `20 ms`, Rule-9 CI cap `200 ms`).
- **`glacial-icecap-v1` L0 tile (`measureBudget`, 3 rounds + 1 warmup, `factor = 1.00`):** **`13.04 ms`** (real budget `20 ms`, Rule-9 CI cap `200 ms`).
