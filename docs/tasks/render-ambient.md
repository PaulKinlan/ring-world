---
id: render-ambient
title: "Ambient occlusion: baked horizon plus screen-space GTAO"
milestone: M1.5
wave: 7
package: packages/render
owns:
  - packages/render/src/ambient/**
  - packages/render/workbench/ambient.html
  - tools/bench/gpu-checks/render-ambient.ts
depends_on: [contract-render-hifi, render-taa, render-terrain]
critical_path: false
size: M
design: [33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

Grounded, deep-looking forests and valleys: occlusion from the terrain's horizon everywhere, and screen-space ground-truth occlusion near the camera at the hero tier (33 pillar 6).

## Consumes

Terrain height tiles; depth and `normalRoughness`; `motion`; `PASS_ORDER.ambient`; sky light from `render-atmosphere-hifi`.

## Produces

- `ambient/horizon.ts` + WGSL: horizon occlusion per terrain tile texel, computed with
  the tile (8 directions, as the demo's `MAP_DERIVE`), stored beside the heights.
- `ambient/gtao.wgsl` + `pass.ts` (order 260): half-resolution GTAO with temporal
  accumulation and a bilateral upsample (hero); laptop uses the baked term only.
- An include `ambientAt(...)` used by every lit pass.

## Steps

1. Tests: horizon occlusion of an analytic bowl; GTAO of a flat plane is 1.
2. Implement; workbench with a forest scene.

## Definition of done

- Tests pass; no haloing around trunks in the software capture.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-ambient` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Ambient GPU time (hero 0.6 ms); screenshots of a forest floor with and without.

## Out of scope

Global illumination beyond sky light and occlusion (later, if ever).
