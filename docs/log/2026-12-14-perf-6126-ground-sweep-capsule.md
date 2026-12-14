# 2026-12-14 — `perf(worldgen)`: accelerate `ground.sweepCapsule` and `sampleSurface` probes (`#6126`)

- **Issue:** Closes #6126 (see #5376, complements #6088)
- **Branch:** `antigravity/perf-6126-ground-sweep-capsule`
- **Scope:** Strictly `packages/worldgen/src/terrain/ground*.ts`, `packages/worldgen/src/terrain/ground*.test.ts`, and this log file (zero `packages/core` or `pnpm-lock.yaml` changes).

## Problem & Baseline Plan

- Baseline `terrain.bench.ts` (`ground.sweepCapsule`) and moving-walk ticks in `packages/worldgen/src/terrain/ground.ts` & `ground-sweep-cache.ts` invoke repeated `sampleSurface` wrapped height probes, curvature checks, carve set gathers, and temporary objects per sweep.
- Measuring clean baseline before optimizing `packages/worldgen/src/terrain/ground*.ts` with strict parity tests.
