---
id: sim-core
title: "Sim worker, fixed tick, game clock and debug fly camera"
milestone: M1
wave: 2
package: packages/sim
owns:
  - packages/sim/src/core/**
  - packages/sim/src/clock/**
  - packages/sim/src/fly/**
  - packages/sim/src/worker.ts
  - packages/sim/src/index.ts
depends_on: [transport, obs-client]
critical_path: false
size: M
design: [05-architecture.md, 14-threads-and-workers.md]
---

## Goal

The local server of 05 at its smallest: a worker with a fixed 60 Hz tick, the game
clock, systems found by folder scan, and the debug fly camera (21: the first movement
the prototype gets, and the tool every agent uses to check terrain and the arch).

## Consumes

`Channel`, `SnapshotReader/Writer` from `transport`; input and view layouts,
`messages.ts`, `deltaS` from `core`; `obs`. The player design in
`docs/design/21-player-movement-and-camera.md` (PR 8) once merged.

## Produces

- `startSimWorker(scope)`; tick loop with accumulator (max 5 catch-up steps, then drop
  time and count it); `System { name; order; tick(world, dtS) }` found with
  `import.meta.glob('../*/system.ts')`.
- Clock: game time in float64 seconds; `setTimeScale` (0 to 100,000×), `setTime`; `?t=`
  handled by `app-shell` through `light.timeForDayFraction`.
- Fly camera system: speed on a log scale 1 m/s to 1,000 km/s (mouse wheel, read as the change in
  `wheelAccum`), moves in
  ring coordinates with `deltaS`-safe wrapping, no collision.
- `followPath` (from `core` messages): moves the view along keyframes for benchmarks,
  ignoring input, and sends `pathDone` at the end.
- Writes `ViewSnapshot` every tick (current and previous position for interpolation);
  sends `view` to main at most twice a second. Writes `lookConsumedX/Y` with
  `yaw` and `pitch` so render predicts only new look input.

## Steps

1. Tests (Node, no worker needed for systems): fixed-step determinism (same inputs →
   same positions after 10,000 ticks); fly across `s = 0` without a jump; clock scaling.
2. Worker wiring test in Chromium.

## Definition of done

Tests pass; sim tick under 0.5 ms with only the fly system; agents can fly anywhere
with `?flags=fly`.

## Out of scope

Walking and the capsule controller (`player-controller`), survey (`survey-pointer`).
