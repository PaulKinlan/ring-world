# Simulation and rendering run in separate workers

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Open point T1 in `docs/design/14-threads-and-workers.md` and P2 in the implementation plan.

## Decision
Two workers: one for the simulation, one for rendering. The benchmark scenes measure
the hand-over delay; render applies new look input itself so turning the view has no
extra tick of delay.

## Consequences
The sim stays shaped like the future multiplayer server from the start.
