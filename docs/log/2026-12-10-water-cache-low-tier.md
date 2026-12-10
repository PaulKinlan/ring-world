# 2026-12-10: blocky holes in water on phones (water tile cache on the low tier)

Reported by Paul from Android Chrome: large tile-shaped sand blocks and water rectangles in a
staircase pattern along coasts and across a sea.

## Cause

Every coarse-pointer device (all phones) starts on the `low` quality tier. `waterCacheCapacity`
gave `low` only 96 wet-tile slots (high: 256), while TerrainPass keeps 256 on `low`. A wide sea
or tidal flat in view needs more than 96 wet tiles, so the LRU cache kept evicting tiles that
were on screen. Each missing tile showed as a 64-512 m square of bare terrain (the sand blocks),
or the pass fell back to a coarse parent tile drawn over finer terrain (water rectangles over
sand). The lighter-graphics offer (PR 4571) moves slow desktops to `low` too, so they would have
hit this as well.

## Fix

`WATER_CACHE_SLOTS = 256` on every tier (still clamped to the device's maxTextureArrayLayers,
256 by default in WebGPU). Cost: about 21 MB of texture memory instead of 8 MB
(rgba32float + rgba8unorm, 65x65 per layer). Unit tests updated (`tiles.test.ts`,
`pass.test.ts`).

## Checked

Local dev server, headless Chromium on SwiftShader, `/r/amber-hollow/ba-bil/-4980.736,0?class=great&t=0.4&alt=60&look=0,-12`:

- Desktop `?q=high`: clean sea before and after.
- Desktop `?q=low`, and Pixel 7 landscape emulation (starts on `low`): before, large sand
  slabs and water squares; after, clean sea. Still wrong after 150 s before the fix, so it is
  not a loading race.

Screenshots are in the project files under `water-holes/`.
