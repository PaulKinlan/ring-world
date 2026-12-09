# 2026-12-09 — Standalone Whole-Ring Ecology Workbench (#1244)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1244 (`Refs #537`, `docs/tasks/worldgen-ecology-grid.md` follow-up)
- **Branch:** `antigravity/feat-worldgen-ecology-workbench`

## Summary

Added the standalone browser visualiser workbench `packages/worldgen/workbench/ecology.html` for the deterministic whole-ring coarse fixed-point ecology grid (`@arcward/worldgen` `#1164`):

- Ring preset & custom name selector, configurable cell budget (`maxCells`) and deterministic warmup steps.
- Toroidal whole-ring heatmap canvas (`s` around ring × `u` rim-to-rim) supporting 6 view modes: Total Producers, Total Consumers, Dominant Role, Selected Species, Environmental Damage (`damageQ16`), and Static Suitability (`suitabilityQ16`).
- Interactive click/drag painting brushes (`setCellDamage` damage/heal, `applyCellDelta` boost/harvest for the selected species) plus hover cell inspector (temperature, wetness, land fraction, damage, dominant species).
- Simulation transport (Play/Pause, +1, +10, +50, Reset, steps/frame) with live seasonal forcing telemetry (`SeasonCycle` kind, phase angle, `tempDeltaC`, `wetnessScale`, `growthScale`, step CPU ms).
- Live 4-guild trophic biomass sparkline chart (producers, herbivores/pollinators, predators, recyclers/filter-feeders) and interactive food-web species table (`totalSpeciesMass`).
- In-browser deterministic binary snapshot round-trip (`encodeEcologyState` / `decodeEcologyStateInto`).
- Strictly DOM-safe (`createElement` / `textContent` / `replaceChildren`, zero `innerHTML`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/worldgen lint`: PASS (`biome check .`, 138 files, 0 issues)
