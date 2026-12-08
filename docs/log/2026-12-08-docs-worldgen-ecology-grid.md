# 2026-12-08 — Task spec `docs/tasks/worldgen-ecology-grid.md`

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Branch / base:** `antigravity/docs-worldgen-ecology-spec` off `origin/main` (`6a1d198`)

## What I did

- Read `docs/design/12-living-world.md`, `docs/decisions/2026-12-08-ecology-simulated-everywhere.md`,
  `docs/decisions/2026-12-08-seasons-and-migrations.md`, `docs/tasks/worldgen-tree-of-life.md`,
  `packages/worldgen/AGENTS.md`, and verified consumed exports in `packages/worldgen/src/index.ts`,
  `packages/worldgen/src/climate/climate.ts`, and `packages/worldgen/src/context/ring-context.ts`.
- Authored `docs/tasks/worldgen-ecology-grid.md` (`milestone: M3`, `wave: 10`, `size: M`,
  owning `packages/worldgen/src/ecology/**` + additive re-exports in
  `packages/worldgen/src/index.ts`, behind `?flags=ecology`).
- Specified:
  - Continuous open-ring grid layout (`computeEcologyLayout`) avoiding branching on `ringClass`,
    with checked great-ring memory arithmetic (`153,808 × 30 × 2 B ≈ 9.23 MB` raw at `100,000 km`
    cells; `< 4.2 MB` at default `ECOLOGY_DEFAULT_MAX_CELLS = 65,536` for 32 species).
  - Pure unsigned fixed-point Q0.16 (`Uint16Array`, `0..65,535`, overflow-free
    `(Math.imul(a, b) >>> 0) >>> 16`) double-buffered column-slice stepping (`stepEcologyCols` +
    `commitEcologyStep`) with toroidal `s` wrap, reflective no-flux rim-wall boundaries along `u`,
    strict mass conservation for pure diffusion, trophic food-web links driven by
    `worldgen-tree-of-life`'s fixed `EcologicalRole` species (no evolution), damage tracking,
    and deterministic warmup balance for `/r/` links.
  - Deterministic `deriveSeasonCycle(spec)` spanning `orbital`, `squares`, and `artificial`
    light schemes without requiring a `packages/core` contract edit up front.
  - Impulse mutators (`applyCellDelta`, `setCellDamage`), zero-allocation `sampleEcologyInto`,
    and versioned little-endian binary snapshot codec (`encodeEcologyState` /
    `decodeEcologyStateInto`).

## Verification

- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm -s tasks` — verified `worldgen-ecology-grid [M]` parses cleanly in wave 10.
