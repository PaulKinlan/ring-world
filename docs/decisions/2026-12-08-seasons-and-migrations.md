# The living ring shows seasons and migrations; species do not evolve

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
With the ecology simulated across the whole ring (decision
`2026-12-08-ecology-simulated-everywhere`), the open question was what a player should
notice because of it, which sets the simulation's speed and whether species evolve.

## Decision
Seasons and migrations. Herds move and plants spread over hours of play, driven by a
season cycle each ring has. Species change only in numbers and range; there is no
evolution.

## Consequences
The ring spec gains a season cycle, generated per ring from its day scheme. The ecology
grid steps often enough for change to show within an hour of play. A ring's tree of
life is fixed by its seed, so species generators stay simple and testable.
