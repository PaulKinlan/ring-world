# 2026-12-15: Early-prefetch spawn terrain tiles & defer inland water (#6558)

- **Issue:** #6558 (Refs #5374)
- **Branch:** `antigravity/perf-6558-early-terrain-prefetch`

## Problem
1. As soon as `genOverview` completes, `apps/web/src/integration/worldgen-link.ts` immediately starts `startInland()` (`INLAND_WATER_IN_FLIGHT = 4`, `INLAND_WATER_PRIORITY = 1e15`), which fills `gen0`'s non-preemptible 2-slot FIFO on single-worker phones while Stage-1 GPU shaders are compiling.
2. `TerrainPass` does not submit any `genTile` job until `onPasses` runs after Stage-1 GPU compilation, leaving worldgen workers idle instead of overlapping spawn terrain generation with shader compilation.

## Work in progress
