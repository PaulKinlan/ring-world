---
id: sim-system-space
title: "Rim-wall launch ports, spin-matched departure, star-centered Float64 flight, and return entry"
milestone: M6
wave: 21
package: packages/sim
owns:
  - docs/tasks/sim-system-space.md
  - packages/sim/src/system-space/**
depends_on: [sim-core]
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 29-leaving-the-ring.md
  - 08-performance-and-observability.md
---

## Goal

Implement Wave M6-A ("Beyond the Ring") simulation kinematics inside `@arcward/sim` behind `?flags=system-space` (`SYSTEM_SPACE_FLAG = 'system-space'`): deterministic rim-wall launch ports standing above atmospheric height along both rim edges, spin-velocity launch departure (`ring.spinMps` — e.g. `~7 km/s` on small rings and `~1,225 km/s` on great rings derived strictly from `RingSpec` data with zero ring-class switching), 64-bit star-centered orbital coordinates, predicted departure trajectory arcs, assisted whole-ring flight, and quintic velocity-matching return entry back to a rim port. Completely dormant (`0` allocations, `0.000 ms`) when `?flags=system-space` is absent.

## Consumes

- From `@arcward/core` (existing, zero changes): `RingPos`, `RingSpec`, `deltaPosS`, `floorMod`, `fromAbsS`, `normalisePos`.
- From `@arcward/ringspec` (existing): `ringKey`.
- From `@arcward/obs` (existing): `obs.event` (discrete launch, orbital entry, return start/dock, and gate jump events only; never per tick).
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

Auto-discovered `system` in `packages/sim/src/system-space/system.ts` (`order: 240`), plus public API exports in `packages/sim/src/index.ts` strictly between `./survey/` and `./thermals/`:

- Constants: `SYSTEM_SPACE_FLAG = 'system-space'`, `SYSTEM_SPACE_PORT_ABOVE_RIM_M`, `SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M`, `SYSTEM_SPACE_TRAJECTORY_SAMPLES = 16`, `SYSTEM_SPACE_LAUNCH_DURATION_S = 6`, `SYSTEM_SPACE_RETURN_DURATION_S = 5`.
- Ports & Kinematics: `rimPortsForRing`, `findRimPort`, `nearestRimPortInto`, `ringPosToStarPosVelInto`, `starPosToRingPosInto`.
- Runtime State & Controls: `systemSpaceEnabled`, `getSystemSpaceState(world): Readonly<SystemSpaceSnapshot> | null`, `beginRimLaunch`, `beginReturnEntry`, `setOrbitalControls`, `requestInterRingJump`, `abortSystemSpaceToSurface`.
- Snapshot Types: `SystemSpaceSnapshot`, `SystemSpacePhase`, `StarVec3`, `RimLaunchPort`, `SystemSpaceShadowPlates`, `SystemSpaceReturnGuidance`, `SystemSpaceOrbitalControls`, `BeginLaunchOptions`, `LaunchOutcome`, `ReturnOutcome`, `JumpRequestOutcome`.

## Budgets

- Dormant (`!world.flags.has('system-space')`): `<= 0.005 ms/tick` (0 allocations).
- Active (`?flags=system-space`, `launching`/`orbital`/`returning`): `<= 0.15 ms/tick` via `measureBudget` (`<= 1.5 ms` CI 10x limit per Rule 9), zero per-frame heap allocations.
