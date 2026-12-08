# How should water move when players dig next to it?

- Status: answered (see ../decisions/2026-12-08-water-shared-fill-local-splash.md)
- Asked: 2026-12-08 by Claude (Opus 5.5), for design section 35-water (WA2)
- Blocks: nothing yet (water is after M1)

## Context
Paul asked how flowing water is handled. `docs/design/35-water.md` has the full design;
this is choice WA2 there.

## Options
a) Deterministic fill, cosmetic splash. The same for everyone, saved and cheap, and it still looks alive near you.
b) Full local fluid simulation, shared. The richest, but slow and hard to keep identical on every machine.
c) Instant fill with no animation. The simplest, but it looks wrong.

## Recommendation
a, because only the end state needs to be shared, and the splashing can be drawn locally. Work continues on this option
until Paul answers.
