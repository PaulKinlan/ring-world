# 2026-12-15 · water-house-site (`#6497`)

## Goal

Select one reachable solo repair site (`classifyFaultScale(workNeeded) === 'solo'`) from `describeRingFaults(ctx)` for the water house fixture table, publish 1 primary and 2 alternate approaches, include a playable `/r/` replay URL, and cover negative/invariance cases (pristine ring, steep slope rejection, Option B excluded window rejection, reload determinism, seam wrap).

## Scope

- `packages/worldgen/src/faults/water-house*`
- `packages/worldgen/workbench/water-house*`

## Status

In progress: scanning bounded fixed seed set offline to select the primary solo fault site and pinned approaches.
