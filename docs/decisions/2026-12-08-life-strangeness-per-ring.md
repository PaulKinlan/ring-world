# How alien life looks varies per ring

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
L1 in `docs/design/12-living-world.md` asked whether life is Earth-like everywhere,
always alien, or varies per ring.

## Decision
It varies per ring, set by the seed, using the same strangeness value that sets how
strange the ring's provinces are (decision `2026-12-08-province-strangeness-per-ring`).
The first ring's life is fairly familiar.

## Consequences
The ring spec has one strangeness value read by both province themes and life
generation. Strangeness widens colour ranges and mutation size, adds limbs and eyes,
and on high values adds a third kingdom (drifters), as in the tree of life sketch.
