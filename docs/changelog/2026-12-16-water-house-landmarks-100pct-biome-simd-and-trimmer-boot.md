---
id: 2026-12-16-water-house-landmarks-100pct-biome-simd-and-trimmer-boot
date: 2026-12-16
title: "Surveyed water house, faster 100% biome generation, and trimmer startup"
summary: "Explore the Sill Weir water house and split condenser tower in a new guided repair encounter, while all 24 biome generators, trees, wildlife, water, sky, and cold startup run dramatically faster."
category: world
tryUrl: "/r/sill-weir/fon-bol/21.855,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs"
tryLabel: "Visit the Sill Weir water house"
highlights:
  - "Surveyed Sill Weir water house: spot the split condenser tower from the overlook and repair the valve"
  - "100% vectorized worldgen: all 24 biome generators, plant placement, tree meshes, and weather run on SIMD"
  - "Lighter rendering & RAM: wildlife, trees, buildings, water, skies, and stamps use far less worker memory"
  - "Cleaner cold boot: eliminated startup animation hitches and trimmed 18 extra chunks from initial load"
milestone: "M4"
prs: [6575, 6700, 6757, 6773, 6696, 6701, 6718, 6753, 6758, 6760, 6762, 6778, 6779, 6739, 6726, 6713, 6727, 6697, 6709, 6724]
---

Explore mode now features a complete landmark encounter on Sill Weir. From the overlook tower, a split condenser tower rises above the ridge skyline and guides you along the dry spillway to a surveyed water house where you can clear gravel, prime the intake, and repair the valve with audible mechanical cues and live captions.

Every single custom biome on the ring now runs on accelerated SIMD math. All 24 biome terrain generators, weather bands, rivers and gullies, plant placement, and cold-boot tree and frond mesh builders have been vectorized with bounded memory and automatic idle cleanup so world streaming finishes in fractions of a millisecond with a smaller memory footprint.

The renderer and initial startup path are substantially leaner as well. Wildlife animation packing, tree packing, buildings, digging meshes, sky and water lookup tables, terrain selection, and surface markings all cut worker memory and compute overhead while merging redundant sky passes, eliminating startup animation stalls, and trimming 18 extra bundles from cold boot.
