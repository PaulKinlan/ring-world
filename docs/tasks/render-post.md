---
id: render-post
title: "Exposure, bloom, tone map and grade"
milestone: M1.5
wave: 6
package: packages/render
owns:
  - packages/render/src/post/**
  - packages/render/workbench/post.html
  - tools/bench/gpu-checks/render-post.ts
depends_on: [contract-render-hifi, render-hifi-integration]
critical_path: false
size: M
design: [33-visual-target.md, 34-rendering-pipeline.md, 30-accessibility.md]
---

## Goal

The camera of 33 ("Light and colour"): automatic exposure that never pumps, a soft bloom, a filmic tone map and a named grade, replacing M1's plain tone map (the output step `render-hifi-integration` adds hands over to this pass when present), with the flash limit applied last.

## Consumes

`PASS_ORDER.post`, scene colour after `resolve`, frame uniforms (exposure, art dials), `quality.ts`; the post-tone-map hook from `render-core` used by the flash limit (30).

## Produces

- `post/exposure.ts` + WGSL: luminance histogram in compute (64 bins, log2 range per
  ring class), target from the 50th to 90th percentile, adaptation about 1 s up and
  3 s down, star disc excluded.
- `post/bloom.ts`: dual-filter mip chain (6 levels), threshold-free, energy-conserving,
  firefly suppression on the first level.
- `post/tonemap.wgsl`: ACES-fitted filmic curve, white balance from the star class,
  lift/gamma/gain grade, vignette, grain; each a named dial in the art-dial block.
- `post/pass.ts` (order 850) running them in order, then calling the flash-limit hook.

## Steps

1. Tests: the exposure target of a synthetic histogram; adaptation speed; the tone map
   is monotonic and maps the dial defaults to the demo's look within 2%.
2. Port the demo's grade (`demos/proof-of-look/src/wgsl-passes.js`, `POST`) as the
   starting point; workbench with an HDR test image and sliders.

## Definition of done

- Tests pass; with all dials at default, `ref-first-light` matches the stored software-rendered image within the bench tolerance.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-post` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Post GPU time (laptop 0.3 ms, hero 0.25 ms); screenshots of the five reference views before and after; a capture turning towards and away from the star to check exposure does not pump.

## Out of scope

The flash limit itself (its own follow-up of `render-core`). Lens flares, depth of field, motion blur (later, optional).
