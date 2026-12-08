---
id: m1-integration
title: "Put M1 together and hand it to Paul"
milestone: M1
wave: 6
package: apps/web (and small follow-ups in owning packages)
owns:
  - apps/web/src/integration/**
  - demos/m1-stand-on-the-ring/**
depends_on: [app-shell, render-sky, render-terrain, render-atmosphere, worldgen-overview, light, light-artificial, player-controller, survey-pointer, ui-overlay, bench-harness, deploy-pipeline, render-trees, render-ground-cover]
critical_path: true
size: M
design: [00-vision.md, 01-physics-and-scale.md, 04-rendering.md]
---

## Goal

Every M1 item in plan section 1 working together on a preview deployment, with
benchmark numbers, ready for Paul to stand on each preset and choose the first ring
(D1).

## Steps

1. Replace every stand-in with the real thing (real `Ground` in the controller, real
   overview in the sky, light uniforms from `light`, live plant tiles in the trees pass). Fixes inside other packages go
   to small PRs that their package owners would accept; note each in the log.
2. Run all benchmark scenes on a laptop with an integrated GPU and on a desktop GPU;
   record numbers against the budgets.
3. `demos/m1-stand-on-the-ring/README.md`: the question M1 answers (06 D1: which ring
   first), links to the preview for each preset, numbers, screenshots, known issues.
4. Log file, and a note in the thread asking Paul to review.

## Definition of done

Plan section 1 acceptance list all checked, with evidence; Paul has the links.

## Out of scope

Fixing everything found: new problems become new task files.
