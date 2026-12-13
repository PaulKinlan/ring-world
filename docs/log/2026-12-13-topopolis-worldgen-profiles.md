# Session log: topopolis-v1 curated worldgen profiles

- Date: 2026-12-13
- Branch: `antigravity/topopolis-worldgen-profiles`
- Base: `upstream/main` (`7e99c690`)

## What changed
Added explicit curated `'topopolis-v1'` generator profiles (overriding the `'oneill-habitat-v1'` lineage fallback) across the six primary worldgen subsystems:
- `packages/worldgen/src/ecology/profiles.ts`: higher productivity (`1.18`) and axial corridor migration (`1.32`) with regulated seasonal dampening (`0.62`).
- `packages/worldgen/src/fauna/profiles.ts`: aquatic (`1.34`), radial flight (`1.16`), and maintenance construct (`1.35`) weight multipliers tuned for four-river amphibious habitats.
- `packages/worldgen/src/water/profiles.ts`: `'engineered-canal'` freshwater emphasis (`freshwaterScale: 1.75`, `cascadeScale: 1.15`, `coastalExposure: 0.35`).
- `packages/worldgen/src/transit/profiles.ts`: `'Sub-Hull Helical Vacuum Maglev'` corridor metadata (`nominalCruiseKph: 980`).
- `packages/worldgen/src/climate/profiles.ts`: boreal-to-temperate axial valley offset (`-2 C`, `rainScale: 1.28`, `rainFloorFactor: 0.24`).
- `packages/worldgen/src/life/tree-of-life/profiles.ts`: quad-river amphibious biosphere weights (`aquaticCladeWeight: 1.48`, `wallCladeWeight: 0.72`).

Added curated equality and distinctness assertions in all six `profiles.test.ts` / `option-b.test.ts` suites.

## Verification
- Targeted profile tests (`6 files`, `36 tests`): passed in `7.30 s`.
- Repo checks and full `pnpm check`: run on commit head before push.
