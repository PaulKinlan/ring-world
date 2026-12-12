# A full-grown planted grove marks its texel on the arch, not to scale

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-12 00:17 UTC, on a card in the thread "Build seed carrying" (option "Mark its texel, not to scale"); proposed by Claude Code (Fable 5.2) while building `render-planted-groves-arch` (#4941); question `docs/questions/2026-12-11-groves-on-the-arch.md`

## Context

A planted grove is at most 192 m across (design 56, SC2). One overview texel is kilometres
across on every ring, so to scale a grove never changes the arch there. Design 56 says the
player should be able to find their grove on the arch.

## Decision

- `groveOverviewPatches` tints texels to scale (share of the texel the grove covers), which
  shows on cylinder worlds.
- In addition, a planting at stage `grove` or `mature` (30 days or more, fit 0.25 or better)
  tints the one texel it stands in towards its leaf colour at `GROVE_OVERVIEW_MARK_BLEND`
  (0.6) times its fit, times the usual plant cover cap (0.78).
- Water texels are never changed. The option `mark: false` gives to-scale only.

## Consequences

- A grove is findable on the arch of any ring a month after planting, as one texel.
- The mark overstates the grove's size by a factor of a thousand or more on a ring.
- In a shared world (M4) marks would let a player write a faint picture on the arch one
  texel per planting; the per-day planting limit and identity (#4859) bound that.
