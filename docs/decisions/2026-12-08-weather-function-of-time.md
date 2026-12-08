# Weather is a function of place and time

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice W1 in `docs/design/23-weather-atmosphere-water.md`: fixed weather per place, a
deterministic function of place and time, or a full simulation.

## Decision
Weather is `f(seed, position, world time)`, with a small local simulation near the player
for detail that does not need to agree exactly.

## Consequences
- Everyone in the same place at the same time sees the same storm, and a link with `t=`
  reproduces the sky.
- The sky pass and near clouds sample the same field, so clouds on the arch are real.
- World time is shared by multiplayer servers (22).
