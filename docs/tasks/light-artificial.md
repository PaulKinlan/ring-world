---
id: light-artificial
title: "Artificial light: axis line and track sun"
milestone: M1
wave: 4
package: packages/light
owns:
  - packages/light/src/artificial/**
  - packages/light/src/light.ts
  - packages/light/src/light.test.ts
  - packages/light/src/shader/light-wgsl.ts
  - packages/light/src/shader/light-mirror.ts
  - packages/light/src/index.ts
  - packages/light/workbench/**
  - packages/render/src/sky/artificial/**
  - packages/render/src/sky/pass.ts
  - packages/render/src/sky/sky.wgsl
  - packages/render/src/sky/presets.ts
  - packages/render/src/sky/workbench.ts
  - packages/render/workbench/sky.html
  - tools/bench/gpu-checks/light-artificial.ts
depends_on: [light, render-sky]
critical_path: false
size: M
design: [02-star-and-day-night.md, 03-procedural-generation.md]
---

## Goal

Scheme C of 02 in the first prototype (Paul, decision
`2026-12-08-artificial-light-in-m1.md`), so the small-ring preset gets a real artificial
day: a luminous line along the axis or a small sun on a track, with its state of repair.

## Consumes

`ArtificialLight` in `RingSpec` (`kind: 'axis-line' | 'track-sun'`, `dayLengthS`,
`phase`, `condition`); the light function shape and uniform packing from `light`; the
sky pass include points from `render-sky`.

## Produces

- `light/src/artificial/`: `lightAt` and `lightUniforms` cases for both kinds.
  Axis line: brightness cycles over `dayLengthS` (dimming, not moving), light from
  straight overhead everywhere. Track sun: a small bright source moving along the axis,
  so the light direction sweeps and a place has a short "noon" as it passes. `condition`
  below 1 adds seeded flicker, dead segments and regional outages (02 "Failure as content").
- `render/src/sky/artificial/`: WGSL for drawing the source itself (a glowing line with
  gaps where segments are dead, or a moving disc with a glow) and its light on the arch.
- `ringspec` already chooses scheme C for some small and tuned rings (02); the M1
  small-ring preset is set to use it by default only if Paul prefers that at review.

## Steps

1. Tests: day length and brightness cycle per kind; flicker is deterministic per seed
   and time; dead segments match between CPU and the WGSL mirror at sample points.
2. Implement; add the artificial case to the light workbench and the sky workbench.

## Definition of done

Both kinds visible in the sky workbench and in the game with
`/r/<name>?class=small&light=artificial`; tests pass; sky pass stays inside its 1.5 ms.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check light-artificial` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Full-resolution screenshots of the axis line and the track sun at day, dusk and night on the small and tuned presets; sky pass GPU time with artificial light on.

## Out of scope

Mixed schemes per region (02 "A ring may mix schemes"), mirrors on the rim.
