# 2026-12-09 — Pluggable World Generators: `volcanic-caldera-v1` & `coral-atoll-v1` (`#2219`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

Expanded Arcward's pluggable `WorldGenerator` catalog from 7 to **9 distinct built-in terrains** (`alpine-fjord-v1`, `archipelago-v1`, `canyon-rift-v1`, `coral-atoll-v1`, `oneill-banded-v1`, `oneill-habitat-v1`, `ring-v1`, `terraced-garden-v1`, `volcanic-caldera-v1`), strictly inside `packages/worldgen/src/generators/**` (zero `packages/core` or `pnpm-lock.yaml` edits; 100% pure `@arcward/detmath` + `@arcward/noise`, `workerd`-safe, seam-free `C` wrap, supporting both `rim` and `caps` geometries):

1. **`packages/worldgen/src/generators/volcanic-caldera-v1.ts` (`volcanicCalderaV1Generator`):**
   - Collapsed obsidian-basalt caldera rings, steep annular rim crests, sunken turquoise crater lakes perched in caldera floors, and terraced geothermal valley shelves (pairing directly with `?flags=geothermal-plumes`).
   - Scale-aware across both open Ringworlds (`620–1,350 m` relief) and closed O'Neill cylinders (`<= 12% R` with end-cap foothills).
2. **`packages/worldgen/src/generators/coral-atoll-v1.ts` (`coralAtollV1Generator`):**
   - Sunlit shallow turquoise-emerald lagoon rings (`-1.5` to `-6 m` depth showcasing shallow bathymetry & `?flags=coastal-surf`), curving white-sand barrier reef necklaces with navigable tidal passes, palm-fringed motu islets, and steep cobalt outer trenches.
3. **Registration & Tests (`registry.ts`, `public.ts`, `caldera-atoll.test.ts`):**
   - Registered both in `worldGeneratorStore` and exported via `public.ts`.
   - Verified all 9 built-in generators, live `heightAt`/`generateTile` dispatch, crater lakes, shallow lagoon bathymetry, exact `s = 0 / C` tile wrap, tile-vs-pointwise parity, closed-cylinder scaling, `generateOverview`, `groundFor` capsule sweeps, and Rule-9 L0 tile timing budgets.

## Measurements

- **`volcanic-caldera-v1` L0 tile (`measureBudget`, 3 rounds + 1 warmup, `factor = 1.00`):** **`13.49 ms`** (real budget `20 ms`, Rule-9 CI cap `200 ms`).
- **`coral-atoll-v1` L0 tile (`measureBudget`, 3 rounds + 1 warmup, `factor = 1.00`):** **`7.85 ms`** (real budget `20 ms`, Rule-9 CI cap `200 ms`).
