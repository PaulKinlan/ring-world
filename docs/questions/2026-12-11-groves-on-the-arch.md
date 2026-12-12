# How should a planted grove show on the arch, when a grove is far smaller than one arch texel?

- Status: answered (see ../decisions/2026-12-11-groves-mark-the-arch.md)
- Asked: 2026-12-11 by Claude Code (Fable 5.2), for task `render-planted-groves-arch` (#4941), design 56
- Blocks: nothing yet (the recommended option is built behind `?flags=seed-carrying`)

## Context

Design 56 promises that a planted grove becomes "a red patch you can find on the arch". The
arch is drawn from the overview map. On a ring one overview texel is kilometres across (small
ring: 7.7 km by 5 km; great ring: 58,000 km by 50,000 km), and a grove has a hard size limit
of 96 m radius (SC2, held there by the tile budget). To scale, a full grove covers 0.08% of
one texel on the smallest ring, which is no visible change. Only on cylinder worlds, where a
texel is metres across, does a grove show to scale.

## Options

a) Mark its texel, not to scale. A full-grown grove (30 days, alive) tints the one texel it
   stands in towards its leaf colour, at 60% strength times its fit. You can find your
   groves on the arch of any ring; the mark is much bigger than the grove.
b) To scale only. Groves show on the arch of cylinder worlds and never on a ring.
c) Much larger groves. Raise the size limit to kilometres so groves cover texels honestly.
   Needs a different way to place the plants (the 0.3 ms tile budget does not hold) and
   changes what planting is.

## Recommendation

a). It keeps the promise in design 56 on every ring for almost no cost, and it is one
option (`mark: false`) away from b). Built as a) until Paul answers.

## Answer

Paul, 2026-12-12 00:17 UTC, on a card: a) "Mark its texel, not to scale". Nothing changes in
the code; this is what was built.
