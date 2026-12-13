---
id: bench-worldgen-suite
title: "Pure JS/TS-first and WASM-vs-TS benchmark suite across @arcward/worldgen (100k LOC, 71 WASM kernels)"
milestone: M4
wave: 38
package: packages/worldgen
owns:
  - packages/worldgen/src/**/*.bench.ts
  - packages/worldgen/package.json
depends_on: []
critical_path: false
size: M
design:
  - 03-procedural-generation.md
  - 08-performance-and-observability.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Close the single largest CPU and WASM benchmark gap in Arcward: `@arcward/worldgen` (`100,110` runtime TS LOC, `71` checked-in `.wasm` modules accounting for `109.38 MiB` desktop linear RAM, `0` `.bench.ts` files today). Establish reproducible, pure-JS/TS-first benchmarks across EVERY major worldgen stage — including pure-TS orchestration, caching, biome/province dispatch, and stages with zero WASM — paired apples-to-apples with WASM execution modes (using existing fallback toggles) plus cold compile/instantiate and memory-residency reporting so agents can objectively decide where WASM pays off, where modules should consolidate, and where pure JS/TS wins.

## Consumes

- Existing `@arcward/worldgen` public & internal modules (`terrain`, `water`, `water/carve`, `climate`, `context`, `features`, `caves`, `ecology`, `life/placement`, `life/shapes`, `overview`, `hull`, `telescope`, `transit`, `generators`, `volume`, `weather`, `journeys`, `groves`).
- Existing `@arcward/ringspec` presets (`presets.great`, `presets.small`, `presets.tuned`, `presets.orbital`, `presets.bishop`).
- Existing `BUDGETS` constants in `@arcward/core` (`tileGenMs: 4`, `overviewMs: 300`, `heightAtUs: 5`, `waterAtUs: 2`, `waterNetworkMs: 50`, `sectorFeaturesMs: 30`, `featureLookupUs: 20`).

## Produces

- `packages/worldgen/src/terrain/terrain.bench.ts`: pure-TS vs. WASM `heightAt`, `ground.sweepCapsule`, L0/L2/L4 `generateTile`, and `RingContext` sea-level calibration + province blend.
- `packages/worldgen/src/water/water.bench.ts`: pure-TS vs. WASM `waterAt`, `gatherRegion`, `carvePoint` (same-block & seam-straddling), `prepareProvinceCarve` (`carve-kernel` 96-page lifecycle cost!), and tile carve rasterization.
- `packages/worldgen/src/features/features.bench.ts`: pure-TS vs. WASM `featuresNear` (cold & warm), `sectorFeatures`, `walk-base5`, `probe-waterfall` (`230 B` vs. `640 KiB` ROI check!), `caves` (`caveSampleInto`, `queryNearbyCaveEntrances`), and `climateAt`.
- `packages/worldgen/src/life/life.bench.ts`: pure-TS vs. WASM `placePlants` (L2 tile batch, `pass2-batch` 4-kernel memory check), `life/shapes`, `groves`, `ecology` (`createEcologyGrid`, `stepEcology`), `journeys`, `overview` (`generateOverview`, `applyOverviewPlants`, `cylinder-overview`), `hullSurfaceInto`, `telescopeView`/`telescopePatch`, and `transit` lattice init.
- `packages/worldgen/package.json`: additive `"bench": "vitest bench --run"` (or deterministic Node runner script consistent with `packages/detmath/package.json`) producing a clean JS/TS vs. WASM decision table.

## Steps

1. Audit `@arcward/worldgen` fallback toggles (e.g., `setForce*TsFallback` / pure-TS entrypoints) and enumerate pure-TS-only hot stages (`journeys`, `groves`, `water/carve` orchestration, `features` spatial walk, `caves` queries, `biome` dispatch).
2. Author the four domain `.bench.ts` files covering pure JS/TS FIRST for every subsystem, followed by paired pure-TS vs. WASM runs on identical deterministic seeds (`presets.great` and `presets.small`) with checksum sinks preventing dead-code elimination.
3. Measure cold single-call compile/instantiate overhead alongside steady-state `p50`/`p95` and print an objective `JS/TS vs. WASM` table (speedup, `N_amortize` estimate, linear RAM pages, budget status vs. `@arcward/core` `BUDGETS`).
4. Wire `"bench"` script into `packages/worldgen/package.json` without changing any dependencies or `pnpm-lock.yaml`.
5. Run `pnpm --filter @arcward/worldgen bench`, `tsc --noEmit`, `biome check`, and `@arcward/worldgen` Node tests; record full empirical numbers in `docs/log/YYYY-MM-DD-bench-worldgen-suite.md`.

## Definition of done

- `pnpm --filter @arcward/worldgen bench` runs cleanly in Node (`< 60 s`) with zero flaky wall-clock test failures (timing assertions, if any, respect `AGENTS.md` Rule 9).
- Every major worldgen subsystem (both pure-TS-only and WASM-backed) has measured pure-JS/TS baseline numbers alongside WASM comparisons where applicable.
- Specifically surfaces objective ROI data on top audit offenders (`carve-kernel`, `pass2-batch`, `probe-waterfall-kernel`, `caves-kernel`, `transit-kernel`, `plants-kernel`, `overview-wasm`) to guide `perf-wasm-residency-and-consolidation`.
- Zero edits outside `packages/worldgen/src/**/*.bench.ts` and `packages/worldgen/package.json` (plus the work log).
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Modifying runtime `.ts`, `.wat`, or `.wasm` production code inside `packages/worldgen` (benchmarks only; optimizations belong in `perf-wasm-residency-and-consolidation` or follow-up hill-climb PRs).
- Editing `packages/core` or `tools/bench`.
