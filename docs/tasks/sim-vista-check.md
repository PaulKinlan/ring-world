---
id: sim-vista-check
title: "Does this photo solve the hunt?"
milestone: ideas
wave: 27
package: packages/sim
owns:
  - packages/sim/src/vista-hunts/**
depends_on: [worldgen-vista-hunt]
critical_path: false
size: S
design: [57-vista-hunts.md]
---

## Goal

Given a camera pose, field of view and time, say whether the hunt is solved, and if not, which part is missing.

Idea G7 (Vista hunts). Flag-only (`?flags=vista-hunts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`VistaHunt` and its predicate; terrain line of sight from the sim.

## Produces

- `checkVista(hunt, pose, fovDeg, timeS): { solved, missing?: 'place' | 'time' | 'framing' | 'blocked' }`: pure.

## Steps

1. Tests first: the generator's own solution solves; the same framing an hour late reports `time`; a hill in the way reports `blocked`.
2. Build.

## Definition of done

Tests pass.

## Out of scope

Interface.
