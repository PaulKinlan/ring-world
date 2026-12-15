---
id: 2026-12-15-smaller-downloads-smoother-starts-and-climbs
date: 2026-12-15
title: "Much smaller downloads, smoother starts, and easier uphill walking"
summary: "The game downloads about 83 MB less, the world starts building sooner with fewer hitches in the first seconds, and walking up steep slopes stays smooth."
category: performance
tryUrl: "/"
tryLabel: "Start a fresh walk"
highlights:
  - "About 83 MB less to download: compressed 3D models and fewer oversized ground textures"
  - "The world generator starts sooner and the first screen is lighter to load"
  - "Fewer stutters while optional features switch on after the first frame"
  - "Climbing steep hills no longer jitters or slows the simulation"
milestone: "M4"
prs: [6435, 6448, 6464, 6474, 6480, 6484]
---

Arcward is noticeably lighter to fetch. Every 3D model is now stored in a compressed form that decodes to exactly the same shape, and redundant extra-large copies of the ground textures are gone, so a full visit downloads about 83 MB less.

Starting up is smoother as well. The world generator loads only what it needs for the ground under your feet before fetching the rest, the main game script is smaller, and optional features now switch on a few at a time between frames instead of all at once. Walking uphill on steep, uneven ground also runs several times faster and no longer jitters back and forth on concave slopes.
