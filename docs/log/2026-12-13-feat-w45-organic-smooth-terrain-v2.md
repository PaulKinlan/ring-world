# 2026-12-13 — Wave 45-A: Versioned Organic Smooth-Terrain Generator (`v2`, `#5876`)

## Goal
Implement a versioned organic smooth-terrain generator (`terrainVersion: 2`) using C2 smooth-abs multifractal ridges (`smoothRidged2`), gentle low-frequency domain warp, and a padded `69x69` `v128` SIMD thermal talus + crest-rounding relaxation pass inside `terrain-kernel.wat`, while preserving `v1` (`ridged2` and existing `/w/` worlds) bit-for-bit identically.

## Plan
1. Inspect `packages/noise/src/fractal.ts`, `packages/worldgen/src/terrain/**`, and how `RingSpec` / URL parameters select generator versions (`v1` vs `v2`).
2. Add C2 smooth-abs `smoothRidged2` in `packages/noise/src/fractal.ts` without touching `ridged2` or `fbm2`.
3. Implement `v2` smooth-terrain synthesis + `69x69` `v128` SIMD thermal talus relaxation in `packages/worldgen/src/terrain/wasm/terrain-kernel.wat` and TS reference parity in `packages/worldgen/src/terrain/**`.
4. Verify zero seam mismatch across all 4 shared tile borders, bit-identical `v1` preservation, `< 0.15 ms` incremental tile cost via `bench:logic`, and Metal 3 visual verification when `[chromium-slot]` is granted.
