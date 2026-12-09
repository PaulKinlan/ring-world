# 2026-12-09 — Pluggable World Generators: `alpine-fjord-v1` & `terraced-garden-v1` (`#2219`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

Expanded Arcward's pluggable `WorldGenerator` showcase from 5 to **7 distinct built-in terrains** (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`, `terraced-garden-v1`), strictly inside `packages/worldgen/src/generators/` (zero `packages/core` or `pnpm-lock.yaml` edits; 100% pure `@arcward/detmath` + `@arcward/noise`, `workerd`-safe, seam-free `C` wrap, supporting both `rim` and `caps` geometries):

1. **`packages/worldgen/src/generators/alpine-fjord-v1.ts` (`alpineFjordV1Generator`):**
   - Steep glaciated U-shaped coastal fjords (algebraic quartic `1 - u^4` troughs — zero `Math.pow`), deep sapphire sea-inlets cutting far inland from a central sound, snow-capped cirque peaks, dark slate cliff walls, and elevated hanging glacial tarns perched in upper cirque bowls.
   - Scale-aware across both open Ringworlds (`~680–1,450 m` relief) and closed O'Neill cylinders (`<= 12%` of cylinder radius with gentle end-cap foothills).
2. **`packages/worldgen/src/generators/terraced-garden-v1.ts` (`terracedGardenV1Generator`):**
   - Monumental 8-tier stepped agricultural terraces (`76%` wide level arable benches + `20%` crisp dressed retaining-wall risers), broad central axial grand canal & orthogonal feeder irrigation canals, and sunken orchard basins.
   - Scale-aware across both Ringworld Builder parkland and Gerard K. O'Neill pastoral closed cylinders.
3. **Registration & Tests:**
   - Registered both generators in `worldGeneratorStore` (`registry.ts`) and re-exported in `public.ts` + generated `packages/worldgen/src/index.ts`.
   - Added `packages/worldgen/src/generators/fjord-garden.test.ts` verifying morphology, hanging glacial tarns, grand canal, exact `s = 0 / C` tile wrap, tile-vs-pointwise height parity, closed-cylinder scaling, `generateOverview`, `groundFor` capsule sweeps, and Rule-9 L0 tile performance.

## Measurements

- **`alpine-fjord-v1` L0 tile (`measureBudget`, 3 rounds + 1 warmup, `factor = 1.00`):** **`13.17 ms`** (real budget `20 ms`, Rule-9 CI cap `200 ms`).
- **`terraced-garden-v1` L0 tile (`measureBudget`, 3 rounds + 1 warmup, `factor = 1.00`):** **`7.20 ms`** (real budget `20 ms`, Rule-9 CI cap `200 ms`).
