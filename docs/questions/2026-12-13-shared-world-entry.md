# How should players get into the shared world?

- Status: answered (see ../decisions/2026-12-13-shared-world-solo-by-default.md)
- Asked: 2026-12-13 by Claude Code (Opus 5.5), for `docs/reviews/2026-12-13-m4-shared-worlds-gap-audit.md` (gap G5)
- Blocks: `web-shared-world-entry`

## Context
The default page is the solo world `/r/<ring>`, and decision `2026-12-08-shared-world-address`
keeps `/r/` untouched forever. The one public world per ring lives at `/w/<ring>/...`
(decision `2026-12-08-one-public-world-per-ring`). Today the only way in is the presence
pill's "Copy /w/ invite link", so almost nobody reaches the shared world.

## Options
a) **Solo by default, with a clear way in.** `/` stays solo. A visible "Explore with others"
   control (and the ring landing) moves you to the same place in `/w/`, showing how many
   explorers are on the ring. One click back to solo.
b) **Shared by default.** `/` lands in `/w/<ring>`, with "Solo" one click away. Most players
   meet others, and moderation is needed from day one.
c) **Ask on first visit.** A one-time choice between solo and shared, remembered.

## Recommendation
Option (a). It keeps the untouched solo world as the calm default while player numbers are
small and moderation is untested, and it can flip to (b) after the M4 exit gate.
