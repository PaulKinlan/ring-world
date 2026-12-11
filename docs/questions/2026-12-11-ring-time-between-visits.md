# How does a ring keep time between visits?

- Status: answered (see ../decisions/2026-12-11-ring-time-is-real-time.md)
- Asked: 2026-12-11 by Claude Code (Fable 5.2), for issue #5052 and section `docs/design/46-the-ring-keeps-time.md`
- Blocks: W6 notifications (#4906, #4907)

## Context
The game clock restarts from the address's time of day on every load and can be paused,
sped up and jumped, so no event can be promised for a real time (#5052).

## Options
a) **Real time, always.** Each ring's clock follows the real clock for everyone. Pause,
   speed and jump become a preview left with "Return to now".
b) **Real time in shared worlds only.** Private play keeps today's free clock.
c) **Keep today's free clock.** Upcoming events stay in-session; notifications are dropped.

## Recommendation
Option (a). Shared worlds need one sky for everyone, and five ideas depend on real time.
