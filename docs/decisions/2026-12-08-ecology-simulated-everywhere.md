# The ecology is simulated across the whole ring

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
L3 in `docs/design/12-living-world.md` asked how deep the ecosystem simulation goes:
rules only, a live simulation near players, or a full simulation everywhere. The
recommendation was rules only.

## Decision
Full simulation everywhere. Proposed shape (still open to change): a coarse ring-wide
grid of species populations, stepped on game time in fixed-point maths, with individuals
drawn from it only near players.

## Consequences
A world's ecology changes over time, so it becomes part of saved state. `/r/` links open
to the generated starting state, so links still show the same world (0008). Multiplayer
needs one authority stepping the grid. The simulation needs its own performance budget
and golden tests.
