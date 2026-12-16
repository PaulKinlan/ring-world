---
id: 2026-12-16-slimmer-starts-faster-terrain-and-cleaner-codebase
date: 2026-12-16
title: "Smaller initial downloads, faster terrain lookups, and leaner frame setup"
summary: "First-visit downloads dropped to 71.1 kB gzipped with 44% lighter lazy feature bundles, batched SIMD terrain queries speed up horizon maps and elevation lookups, and core render and simulation modules were streamlined."
category: performance
tryUrl: "/r/amber-hollow?class=great&terrainVersion=2&t=0.42"
tryLabel: "Step onto Amber Hollow"
highlights:
  - "Initial bare-page download trimmed to 71.1 kB gzipped across just 7 preload files, tightening the cold-boot budget"
  - "Deferred soundscapes and post-boot helpers shrink lazy feature chunks by 44% alongside leaner stripped CSS and shaders"
  - "Vectorized SIMD batch terrain evaluation accelerates worldgen horizon cards and local grid queries across workers"
  - "Over 20 oversized terrain, simulation, wildlife, audio, and render modules refactored cleanly with 60 fps frame pacing"
milestone: "M4"
prs: [6858, 6860, 6866, 6869, 6870, 6872, 6874, 6878, 6882, 6935, 6944, 6947, 6954, 6960, 6967, 6971]
---

Opening a ring on a cold connection now fetches even less JavaScript before the first painted view appears. Initial page HTML and preload scripts sit at 71.1 kB gzipped across seven preload assets, lazy feature bundles dropped by 44% after deferring ambient soundscape banks and postcard stamps off the startup path, and build-time stripping trims unused styling and shader whitespace across the first-frame render graph.

Elevation and skyline tools are faster both in-world and over the edge gateway. A batched SIMD terrain evaluator now computes contiguous samples across ring seam boundaries in a single pass with zero heap allocations, powering faster horizon cards, local terrain grids, and WebGPU/CPU ground queries while keeping identical terrain elevation across browsers.

Behind the scenes, over twenty large terrain, simulation, wildlife, audio, and rendering subsystems were split into small focused modules without touching frame budgets or visual output, making future tuning and hardware verification faster and safer.
