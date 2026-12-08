# How should rivers be generated?

- Status: answered (see ../decisions/2026-12-08-rivers-first.md)
- Asked: 2026-12-08 by Claude (Opus 5.5), for design section 35-water (WA1)
- Blocks: nothing yet (water is after M1)

## Context
Paul asked how flowing water is handled. `docs/design/35-water.md` has the full design;
this is choice WA1 there.

## Options
a) Rivers first, terrain carved to fit. Water always flows downhill, seamless by construction, fast.
b) Terrain first, rivers traced over it per province. Can look more natural, but pits and odd lakes need fixing, and it costs more to generate.

## Recommendation
a, because it guarantees rivers that make sense and needs no neighbour lookups. Work continues on this option
until Paul answers.
