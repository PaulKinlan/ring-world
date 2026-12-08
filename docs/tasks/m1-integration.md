---
id: m1-integration
title: "Put M1 together and hand it to Paul"
milestone: M1
wave: 5
package: apps/web (and small follow-ups in owning packages)
owns:
  - apps/web/src/integration/**
  - apps/web/src/flags/**   # to delete flags, one small PR each
  - demos/m1-stand-on-the-ring/**
  - tools/bench/gpu-checks/m1-integration.ts
depends_on: [app-shell, render-sky, render-terrain, render-atmosphere, worldgen-overview, light, light-artificial, player-controller, survey-pointer, ui-overlay, bench-harness, deploy-pipeline, walking-skeleton]
critical_path: true
size: M
design: [00-vision.md, 01-physics-and-scale.md, 04-rendering.md]
---

## Goal

Every M1 item in plan section 1 working together on a preview deployment, with
benchmark numbers, ready for Paul to stand on each preset and choose the first ring
(D1).

## Steps

Since the walking skeleton (task `walking-skeleton`, decision
`2026-12-08-rr5-early-skeleton-and-deploy`), every task has already switched its work
on in the deployed page behind a flag. What is left here:

1. Turn each M1 flag on by default, one small PR per flag, checking the preview after
   each; then remove the flag and the stand-in it replaced. Fixes inside other
   packages go to small PRs that their owners would accept; note each in the log.
2. Run all benchmark scenes with `pnpm bench --gpu-check m1-integration` on Paul's
   computer (decision `2026-12-08-rr4-real-gpu-checks`); record numbers against the
   budgets.
3. `demos/m1-stand-on-the-ring/README.md`: the question M1 answers (06 D1: which ring
   first), links to the preview for each preset, numbers, screenshots, known issues.
4. Log file, and a note in the thread asking Paul to review.

## Definition of done

Plan section 1 acceptance list all checked, with evidence; Paul has the links.
The arch in the sky shows the real overview map for every preset: the worldgen worker's
`overview` result (job `genOverview`) reaches the sky pass through `apps/web` (moved here
from `worldgen-overview`, 2026-12-08).

## Out of scope

Fixing everything found: new problems become new task files.

## Needs a real GPU

The agent's own checks are the tests and low-resolution software-rendered screenshots;
numbers from software rendering are never reported as performance. The items below run
with `pnpm bench --gpu-check m1-integration` on Paul's computer, results committed to the
pull request, which carries the `needs-gpu-check` label until then (decision
`2026-12-08-rr4-real-gpu-checks`):

- All four benchmark scenes (`great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`,
  `small-ring-arch`) on the real game page with every M1 feature on by default: frame
  time against the 60 fps budget (plan section 13).
- Full-resolution screenshots of each preset, ground view and arch view.
