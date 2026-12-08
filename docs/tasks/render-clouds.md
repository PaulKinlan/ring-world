---
id: render-clouds
title: "Volumetric clouds and cloud shadows"
milestone: M1.5
wave: 7
package: packages/render
owns:
  - packages/render/src/clouds/**
  - packages/render/workbench/clouds.html
  - tools/bench/gpu-checks/render-clouds.ts
  - tools/bench/scenes/ref-high-day.ts
depends_on: [render-atmosphere-hifi, render-taa]
critical_path: false
size: L
design: [33-visual-target.md, 34-rendering-pipeline.md, 23-weather-atmosphere-water.md]
---

## Goal

Clouds that are weather: lit volumes with bright tops, dark bases and silver edges, in front of distant mountains, casting shadows that cross the land (33 pillar 3).

## Consumes

Coverage and cloud type from the weather function (`weatherAt`, 23) or a stand-in; atmosphere tables and star radiance from `render-atmosphere-hifi`; `motion` and depth targets; `PASS_ORDER.clouds`.

## Produces

- `clouds/noise.ts`: shape (Perlin-Worley, 128³) and detail (32³) noise baked once in
  compute into 3D textures, plus a 2D weather map around the camera.
- `clouds/pass.ts` (order 310): quarter-resolution ray march with blue-noise offsets,
  reprojected and blended over frames, depth-aware upsample and composite. Light: star
  through the cloud (Beer, powder, multiple-scattering octaves), sky light, atmosphere
  between camera and cloud.
- `clouds/shadowmap.ts`: top-down cloud transmittance map each frame, read by
  `shadowAt`.
- Cloud colour and cover for the arch from the same weather function at low detail.

## Steps

1. Tests: coverage remap is monotonic; the shadow map and the march agree on optical
   depth for a test volume within 5%; reprojection rejects disoccluded pixels.
2. Port the demo's `marchClouds` as the reference; then bake noise and go to quarter
   resolution.

## Definition of done

- Tests pass; clouds sit in front of mountains and behind near trees in the software capture of `ref-first-light`.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-clouds` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Clouds GPU time (laptop 0.9 ms, hero 1.4 ms) on `ref-high-day`; a 20 s capture with the weather moving, for flicker and ghosting.

## Out of scope

Rain, snow and lightning (23, later). Flying through clouds at speed (works, but not tuned here).
