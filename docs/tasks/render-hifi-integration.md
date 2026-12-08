---
id: render-hifi-integration
title: "Wire the high-fidelity pipeline into the renderer: targets, prepass, hooks"
milestone: M1.5
wave: 5
package: packages/render
owns:
  - packages/render/src/frame/**
  - packages/render/src/prepass/**
  - packages/render/src/scene-copy/**
  - packages/render/src/terrain/pass.ts
  - packages/render/src/trees/pass.ts
  - packages/render/src/groundcover/pass.ts
  - packages/render/src/ambient/ambient-at.wgsl
  - packages/render/src/shadows/shadow-at.wgsl
  - packages/render/src/reflections/reflection-at.wgsl
  - packages/render/src/vegetation-look/foliage.wgsl
  - packages/render/src/vegetation-look/wind.wgsl
  - packages/render/workbench/hifi.html
  - tools/bench/gpu-checks/render-hifi-integration.ts
depends_on: [contract-render-hifi, render-core, render-terrain, render-trees, render-ground-cover]
critical_path: false
size: M
design: [34-rendering-pipeline.md, 33-visual-target.md, 35-water.md]
---

## Goal

Give every M1.5 rendering task a place to plug in, so they can run in parallel without
touching the renderer or each other's passes: the shared targets, the depth prepass, the
scene copy, the jitter and resolution hooks, the hand-over from M1's tone map to the
post pass, and stub includes that the lit passes already call (34, "The frame" and "Why
this order").

## Consumes

`PASS_ORDER`, `render-targets.ts`, the `prepass(...)` entry on `RenderPass`, the new
frame uniforms and `quality.ts` from `contract-render-hifi`; `render-core`'s frame loop,
targets and tone map; the terrain, tree and ground cover passes as merged in M1.

## Produces

- `frame/` (render-core is done; this task takes the folder over): allocates every
  target in `render-targets.ts` at the internal resolution (resized with dynamic
  resolution), exposes them by name on `FrameContext`; a jitter hook and an
  internal/output resolution hook that `render-taa` registers into; the final output
  step hands over to the pass at order 850 when one is present, and keeps M1's tone map
  as the fallback when it is not.
- `prepass/pass.ts` (order 150): draws the `prepass(...)` variant of every pass that
  offers one (terrain, trees, ground cover, and later water) into depth,
  `normalRoughness`, `motion` and `waterSurface`. The lit passes then draw with depth
  test `equal`.
- `scene-copy/pass.ts` (order 270): copies scene colour (and depth) into `sceneCopy`.
- Terrain, trees and ground cover `pass.ts`: offer `prepass(...)`, and in the WGSL each
  of them loads, add one include line per hook: `ambientAt`, `shadowAt`, and for the
  plants `foliage` and `wind`. That WGSL edit is this task's, in the same pull request;
  later tasks fill the hooks and never edit these passes.
- Stub hooks at the paths the feature tasks own, each returning the neutral value
  (ambient 1, unshadowed, no reflection, M1 plant shading, no wind):
  `ambient/ambient-at.wgsl`, `shadows/shadow-at.wgsl`, `reflections/reflection-at.wgsl`,
  `vegetation-look/foliage.wgsl`, `vegetation-look/wind.wgsl`. Each owning task replaces
  the body, keeping the signature.
- Workbench `hifi.html`: the M1 scene with every target shown in a debug view.

## Steps

1. Tests: every target is allocated once with its declared format and resized with the
   internal size; the frame loop sorts the new orders as 34 lists them; with stubs only,
   the software capture of the M1 reference view matches M1's capture (the plumbing
   changes no pixels).
2. Implement; per-frame code still allocates nothing (heap snapshot over 600 frames).
3. Tell the planning thread when merged: the wave 6 and 7 rendering tasks are unblocked.

## Definition of done

- Tests pass; the M1 capture is unchanged; every target shows in the workbench.
- No file outside `owns` changes.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-hifi-integration` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Prepass GPU time (laptop 0.4 ms, hero 0.4 ms) and that terrain plus plant time drops by
at least as much with depth test `equal`; target memory at both tiers.

## Out of scope

What the hooks compute (their own tasks). The water pass and its prepass variant
(`render-water`, from 35), which plugs into the prepass through the same `prepass(...)`
entry.
