---
id: render-build-check-capture
title: "Capture views of what was just built"
milestone: sidekick-build
wave: 59
package: packages/render
owns:
  - packages/render/src/sidekick-capture-build/**
depends_on: [contract-sidekick-build]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

The brain can look at its own build and fix it (design 77 §7).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Two small WebP views framed on a job's new parts, solo worlds only, size from the quality tier, reusing the #4871 capture path.

## Steps

1. Refuses on `/w/` shared worlds.
2. Under 4 ms of render worker time per capture, measured.

## Definition of done

Capture returns two images for a finished job.

## Out of scope

Refine logic.
