---
id: bench-reference-views
title: "Reference views for judging the look"
milestone: M1.5
wave: 6
package: tools/bench
owns:
  - tools/bench/scenes/ref-first-light.ts
  - tools/bench/scenes/ref-into-the-star.ts
  - tools/bench/scenes/ref-long-dusk.ts
  - tools/bench/scenes/ref-from-the-ridge.ts
  - tools/bench/visual/**
depends_on: [bench-harness, m1-integration]
critical_path: false
size: S
design: [33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

The reference views of 33 as bench scenes with stored images, so every rendering pull request can be compared before and after, and Paul can judge the look from one page.

## Consumes

The bench harness (`?bench=<scene>`), world addresses, the demo's camera presets as a starting point.

## Produces

- One scene file per reference view (`ref-high-day` belongs to `render-clouds`): address,
  time of day, camera path, quality.
- `tools/bench/visual/`: renders each view at low resolution in software (CI) and full
  resolution on a real GPU (`pnpm bench --gpu-check`), stores images, and writes a
  side-by-side HTML page of before and after for a pull request.

## Steps

1. Choose places on a real generated ring that match the demo's views.
2. Store the first images; document how to update them on purpose.

## Definition of done

- `pnpm bench --visual` produces the comparison page locally; CI compares the software images within a tolerance.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check bench-reference-views` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Full-resolution images of every view on Paul's computer, committed as the baseline.

## Out of scope

The views' content (generation tasks).
