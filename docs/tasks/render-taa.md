---
id: render-taa
title: "Temporal anti-aliasing, upscaling and dynamic resolution"
milestone: M1.5
wave: 6
package: packages/render
owns:
  - packages/render/src/resolve/**
  - packages/render/workbench/resolve.html
  - tools/bench/gpu-checks/render-taa.ts
depends_on: [contract-render-hifi, render-hifi-integration]
critical_path: false
size: M
design: [33-visual-target.md, 34-rendering-pipeline.md, 30-accessibility.md]
---

## Goal

A stable image at a lower internal resolution: sub-pixel jitter, a temporal resolve with upscaling to the output, and dynamic resolution that holds 60 frames per second (33 pillar 9, 34 principle 4).

## Consumes

`PASS_ORDER.resolve`, `render-targets.ts` (`motion`, `history`), frame uniforms (jitter, previous view-projection, internal and output sizes), `quality.ts`.

## Produces

- `resolve/pass.ts` (order 800): reprojection by motion vectors (camera motion from
  depth where a pass writes none), neighbourhood colour clamping in YCoCg, sharpening,
  output at full resolution.
- `resolve/jitter.ts`: Halton (2, 3) sequence, 16 phases, written into the frame
  uniforms by the frame loop through the jitter hook `render-hifi-integration` adds.
- `resolve/dynres.ts`: adjusts the internal scale between the tier's limits from the
  GPU time histogram (hysteresis, at most one step per 30 frames).

## Steps

1. Tests on the TypeScript mirrors: jitter sequence sums to zero over a cycle; dynres
   never oscillates on a noisy synthetic frame-time series; reprojection of a static
   scene under camera rotation lands on the same texel within 0.01 px.
2. Implement; workbench with a moving camera over a high-contrast test scene.

## Definition of done

- Tests pass; the workbench shows no shimmer on the test scene in the software-rendered capture.
- Disabled cleanly by quality (`taa: false` falls back to plain upscale).

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-taa` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Resolve pass GPU time (laptop 0.4 ms, hero 0.35 ms at output resolution); a 10 s walk capture on `ref-first-light` for ghosting and shimmer; the internal resolution trace while walking.

## Out of scope

Effects that depend on history (clouds, ambient occlusion) keep their own reprojection in their tasks. Frame generation.
