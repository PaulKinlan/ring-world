# A migration journey lasts one ring year, in real time

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul, 2026-12-12 00:13 UTC, on a card in the thread "Build follow the migration" (option "Keep the ring's own year"); proposed by Claude Code (Fable 5.2) after building G8 (#4946, #4947, #4948)

## Context

Design 58 (choice FM1) said journeys run in real time on the ring's calendar and imagined a
journey "over days". Once built, a ring's year (one cycle of its seasons) turned out to be 8
to 32 real hours on the preset rings. So a journey lasts an evening to a day and a half, with
4 to 6 stages of 45 minutes to 2.5 hours each.

## Decision

Keep it as built. A journey is one ring year of real time, and herds follow the ring's own
seasons. Nothing in `packages/worldgen/src/journeys` changes.

## Consequences

- A journey can be finished in one evening or over a day, and a missed stage is gone.
- The herds stay in step with the seasons the player sees, and with "watch a year pass"
  (design 59).
- The other option was to stretch each journey over 3 to 5 real days, which would have
  broken the link to the ring's year.
