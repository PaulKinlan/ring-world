---
id: render-shadows
title: "Terrain self-shadowing and cascaded shadow maps"
milestone: M1.5
wave: 6
package: packages/render
owns:
  - packages/render/src/shadows/**
  - packages/render/workbench/shadows.html
  - tools/bench/gpu-checks/render-shadows.ts
depends_on: [contract-render-hifi, render-hifi-integration]
critical_path: false
size: L
design: [33-visual-target.md, 34-rendering-pipeline.md, 24-streaming-and-lod.md]
---

## Goal

Long soft shadows across the land when the star is low, and trees, rocks and buildings that sit on the ground instead of floating on it (33 pillar 1 and 6).

## Consumes

`PASS_ORDER.prepare` and `PASS_ORDER.shadows`, terrain height texture arrays and tile lookup from `render-terrain`, frame uniforms (star direction), `quality.ts`.

## Produces

- `shadows/heightfield.ts` + WGSL: compute pass that marches the star direction over the
  resident terrain tiles and writes a soft shadow term per tile texel (penumbra from the
  closest miss), redone only for tiles that changed or when the star moves more than a
  set angle. Port of the demo's `MAP_SHADOW`.
- `shadows/cascades.ts`: 2 (laptop) or 4 (hero) cascades, texel-snapped, fitted to the
  view; `shadows/pass.ts` (order 50) renders registered casters (trees, props, structures)
  with indirect draws supplied by their own passes through a caster registry.
- `shadows/shadow-at.wgsl` (replacing the stub from `render-hifi-integration`): one include, `shadowAt(worldPos, normal)`, combining height-field,
  cascades (filtered, blended across cascade edges) and the cloud shadow map when present.
- Contact shadows in screen space for small casters (hero only).

## Steps

1. Tests on the TypeScript mirrors: cascade split distances; texel snapping keeps the
   projection stable under sub-texel camera moves; height-field shadow of an analytic
   ridge matches the exact horizon within one texel.
2. Workbench: synthetic terrain plus boxes, star angle slider.

## Definition of done

- Tests pass; the workbench shows no shadow acne or peter-panning at the four star angles in the software capture.
- Every pass that lights a surface uses `shadowAt` (one include, no copies).

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-shadows` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Shadows GPU time per tier (laptop 0.6 ms, hero 1.2 ms) on `ref-first-light` and `great-forest-walk`; a capture of the star moving across a forest edge for shimmer.

## Out of scope

Shadows from clouds (computed by `render-clouds`, sampled here). Shadows from the arch (light schemes, 02).
