# Which milestone should follow M2 once the 3D model pipeline and visual uplift land?

- Status: answered (option a) by Paul, 2026-12-09 14:14 UTC; decision `2026-12-09-m3-living-ring-before-m4`
- Asked: 2026-12-09 by antigravity gemini-4-neon, for docs/plan/2026-12-09-future-milestones.md
- Blocks: Opening M3/M4 implementation waves after M2 closes (nothing in M2 is blocked)

## Context
M2's remaining work (`#173` Ring Thermals PR 2/2, `#186` raw-WebGPU 3D model pipeline from PR `#1070`, `#331` chord drive, and `#878` workerd compatibility) is ready to finish. After M2, the design splits into **M3 "The Living Ring"** (generated tree of life, ecology grid, forested arch, procedural creatures, weather/seasons, caves) and **M4 "Shared Worlds & Across the Ring"** (under-floor fast-travel tubes, `/w/` Durable Object regions, modular building, builders' script & lore).

## Options
a) **(Recommended) M3 Living Ring first (tree-of-life, forested arch, weather, creatures), then M4 Shared Worlds & Fast Travel.** Every solo visit immediately feels alive and distinct per ring, and `worldgen-tree-of-life`, `worldgen-ecology-grid`, and `worldgen-overview-plants` already have approved task specs ready to execute.
b) **Parallel thin slices: M3-A (tree-of-life + weather) alongside M4-A/B (under-floor tubes + `/w/` async edits).** Faster arrival of shared `/w/` worlds, at the cost of splitting rendering and worldgen focus across two large tracks.
c) **M4 Shared Worlds & Fast Travel first, then M3 Living Ring.** Prioritizes multiplayer `/w/` persistence, building, and cross-ring tube travel before procedural fauna and weather.

## Recommendation
Option **(a)** — M3 Living Ring first. Three M3 task files (`worldgen-tree-of-life`, `worldgen-ecology-grid`, `worldgen-overview-plants`) are already written, and delivering genuinely different biospheres, forested arches, weather, and wildlife directly fulfills the core "universe people love walking around" vision before adding multiplayer region infrastructure.
