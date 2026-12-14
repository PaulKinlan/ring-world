# 2026-12-13 — Topopolis Structure & Alternating Four-River Hydrology

## Summary
- Added an optional `waterAt` hook on `WorldGenerator` (`packages/worldgen/src/generators/types.ts`) and `evalWater` on `CylinderTerrain` (`packages/worldgen/src/generators/cylinder-generator.ts`), consulted first by `groundAndWaterAt` (`packages/worldgen/src/terrain/layers.ts`). Existing generators without `evalWater` fall back unchanged to the `sea` / `none` rule.
- Implemented `evalTopopolisWater` and exported lane metadata helpers (`TOPOPOLIS_RIVER_COUNT`, `TOPOPOLIS_BARRIER_START`, `topopolisRiverCentreNorm`, `topopolisRiverLaneSample`) in `packages/worldgen/src/generators/topopolis-v1.ts` without modifying `evalTopopolisHeight`, `classifyTopopolisMaterial`, or `topopolisGenerateTileWasm` (0-ULP WASM/TS parity preserved).
- Replaced non-neutral labels in `topopolis-v1.ts` and `lazy.ts` with `'Topopolis (Four-River Axial)'`.
- Added pure deterministic structural & infrastructure geometry evaluators in `packages/worldgen/src/topopolis/geometry.ts` + `public.ts` + `geometry.test.ts` and documented the design in `docs/design/76-topopolis-biosphere-and-infrastructure.md`.

## Verification
- Verified `topopolis-v1.test.ts` (including 0-ULP WASM/TS parity and new `createWater` alternating flow / gorge surge / dry interfluve / lateral transfer tests), `geometry.test.ts`, `water/water.test.ts`, and full affected `pnpm check`.
- Merged latest `PaulKinlan/ring-world:main` (`0c8646804`) and renumbered design doc to `76` (`docs/design/76-topopolis-biosphere-and-infrastructure.md`) to avoid collisions with `74` (`#5864`) and `75` (survival mode), adding explicit wrap-seam water continuity and multi-offset alternating river checks in `topopolis-v1.test.ts`.
- Refreshed `packages/address/src/golden/links-1-dev.json` via `pnpm gen-release snapshot` (`GEN_VERSION` `1-dev`: `topopolis-v1` water samples updated from `"sea"` to `"river"`).
