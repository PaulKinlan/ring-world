---
id: 2026-12-16-slimmer-starts-faster-terrain-and-cleaner-codebase
date: 2026-12-16
title: "Smaller initial downloads, faster terrain lookups, and leaner frame setup"
summary: "First-visit downloads dropped to 71.1 kB gzipped with 44% lighter lazy feature bundles, batched SIMD terrain queries speed up horizon maps and elevation lookups, and 42 large engine modules were refactored cleanly."
category: performance
tryUrl: "/r/amber-hollow?class=great&terrainVersion=2&t=0.42"
tryLabel: "Step onto Amber Hollow"
highlights:
  - "Initial bare-page download trimmed to 71.1 kB gzipped across just 7 preload files, tightening the cold-boot budget"
  - "Deferred soundscapes and post-boot helpers shrink lazy feature chunks by 44% alongside leaner stripped CSS and shaders"
  - "Vectorized SIMD batch terrain evaluation accelerates worldgen horizon cards and local grid queries across workers"
  - "42 oversized terrain, simulation, wildlife, audio, and render modules split cleanly with zero 2,000+ line files left"
milestone: "M4"
prs: [6858, 6860, 6866, 6869, 6870, 6872, 6874, 6878, 6882, 6935, 6944, 6947, 6954, 6956, 6960, 6967, 6971, 6973, 6977, 7003, 7007]
---

Opening a ring on a cold connection now fetches even less JavaScript before the first painted view appears. Initial page HTML and preload scripts sit at 71.1 kB gzipped across seven preload assets, lazy feature bundles dropped by 44% after deferring ambient soundscape banks and postcard stamps off the startup path, and build-time stripping trims unused styling and shader whitespace across the first-frame render graph.

Elevation and skyline tools are faster both in-world and over the edge gateway. A batched SIMD terrain evaluator now computes contiguous samples across ring seam boundaries in a single pass with zero heap allocations, powering faster horizon cards, local terrain grids, and WebGPU/CPU ground queries while keeping identical terrain elevation across browsers.

Across the core engine, 42 oversized terrain, simulation, wildlife, audio, web boot, and WebGPU render modules were split into small focused submodules—leaving zero files over 2,000 lines anywhere in the repository and zero runtime render modules over 1,000 lines—while holding smooth 60 fps frame pacing and unchanged hardware visuals.
