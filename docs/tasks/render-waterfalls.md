---
id: render-waterfalls
title: "Waterfalls, rapids and the rim cascades"
milestone: M1.5
wave: 9
package: packages/render
owns:
  - packages/render/src/waterfalls/**
  - packages/render/workbench/waterfalls.html
  - tools/bench/gpu-checks/render-waterfalls.ts
  - tools/bench/scenes/waterfall.ts
depends_on: [render-water, worldgen-water-network]
critical_path: false
size: M
design: [35-water.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

Falling water as a landmark: a fall you can find by its mist from kilometres away, and
rim cascades kilometres tall that turn to mist before they land (decision
`2026-12-08-rim-cascades`).

## Consumes

The feature list (falls, rapids, rim cascades with position, drop and discharge) from
`worldgen-water-network`, delivered with the network result; the water pass and looks
from `render-water`; the atmosphere and frame uniforms.

## Produces

- `waterfalls/pass.ts`: flowing mesh ribbons down each fall (width from discharge,
  scrolling normal and foam), instanced, culled by distance and size on screen.
- Mist: soft billboards near the base at the laptop tier; a small ray-marched volume
  per large fall at hero. Rim cascades are drawn as tall mist columns lit by the sun,
  visible from hundreds of kilometres, fading into aerial perspective.
- Rapids: extra foam and brighter flow on reaches flagged steep (a parameter fed to
  `render-water` through a small documented hook in its folder; ask its owner).
- Bench scene `waterfall`; `gpu.waterfalls` timing.

## Steps

1. Tests for ribbon geometry (follows the drop, no gaps at the lip) and the cull rule.
2. Workbench with three synthetic falls of 10 m, 300 m and 5 km.
3. Behind `?flags=render-waterfalls`, then on by default.

## Definition of done

Tests and golden screenshot pass; a rim cascade is findable by eye from 200 km in the
game on the preview.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-waterfalls` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

`gpu.waterfalls` at 1080p (budget 0.4 ms laptop tier, 1 ms hero, inside the water line of 35); screenshots of a 300 m fall from its base and a rim cascade from 200 km; a 10 s capture of the mist to look for popping.

## Out of scope

Sound of falls (25); spray that wets the player; frozen falls.
