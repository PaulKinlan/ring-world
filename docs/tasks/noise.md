---
id: noise
title: "Periodic lattice noise and fractals"
milestone: M1
wave: 2
package: packages/noise
owns:
  - packages/noise/**
depends_on: [rng, detmath]
critical_path: true
size: M
design: [03-procedural-generation.md]
---

## Goal

Noise that wraps exactly round the ring and gives identical bits everywhere, in the
forms terrain needs.

## Consumes

`hash2`, `hash3`, `toUnit` from `rng`; `detmath`.

## Produces

```ts
interface Periodic2 { periodX: number; periodY: number | 0 }   // integer lattice periods; 0 = no wrap
value2(seed32, x, y, p: Periodic2): number          // [-1, 1]
gradient2(seed32, x, y, p: Periodic2): number       // [-1, 1], quintic fade
gradient2d(seed32, x, y, p, out: Float64Array): void // value plus analytic derivatives (for slope and erosion-like shaping)
interface Octaves { octaves: number; lacunarity: 2; gain: number; firstPeriodX: number; firstPeriodY: number }
fbm2(seed32, x, y, o: Octaves, octaveStart?: number, octaveEnd?: number): number
ridged2(seed32, x, y, o: Octaves, octaveStart?, octaveEnd?): number
warp2(seed32, x, y, o: Octaves, strength: number, out: Float64Array): void
```

Coordinates are in lattice units of the first octave. Lacunarity is exactly 2, so each
octave's period is an integer multiple of the previous: the ring wraps at every octave.
`octaveStart`/`octaveEnd` let a tile of a given level skip octaves it cannot show and
let fine detail be added on top of coarse (03 rule 3).

## Steps

1. Tests: periodicity (value at `x` equals value at `x + period`, bit for bit, at many
   points, every function); continuity across lattice cells; range; golden fingerprints
   of a 256² sample per function; `fbm2(0, n) == fbm2(0, k) + fbm2(k, n)` within 1e-12.
2. Implement; no allocation per call.
3. Workbench `workbench/index.html`: sliders for octaves, gain, warp; shows a tile and
   its wrapped neighbour side by side.
4. Bench: `fbm2` with 8 octaves, target under 150 ns per call.

## Definition of done

Tests and golden fingerprints pass in Node and Chromium; bench numbers in log; workbench runs with `pnpm wb noise`.

## Out of scope

Simplex-family noise and 3D volume noise (M2 digging).
