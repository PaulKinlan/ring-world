# Signal fires burn on the real clock, and one feeding adds twelve hours

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 19:35 UTC, on a card in the thread "Build signal fires on the arch" (option "Accept as built"); proposed by Claude Code (Fable 5.2) while building `sim-signal-fires` (#4924)

## Context

Design 52 says a fire burns for 12 real hours and can be fed up to a day (choice SF1). The
sim has two clocks: the game clock, which can be scaled and paused, and the wall clock. The
design does not say how much one feeding adds, or what "up to a day" is measured from.

## Decision

- Fire times are real seconds since 1970, passed in by the caller. The game clock's scale and
  pause do not change how long a fire burns, and a fire burns down while the game is closed.
- One feeding adds 12 hours. A fire never has more than 24 hours left: feeding sets its end
  to the earlier of "end + 12 h" and "now + 24 h". A fire that is fed at least once a day
  never goes out.
- A fire that has burnt out cannot be fed; it is dropped from the log the next time a fire
  is lit.
- The limits (three alight per author, 50 m apart) count only fires that are alight.

## Consequences

- The shared version (#4927) can use the same rule with the server's clock.
- A player who changes their device clock can stretch their own local fires. That only
  affects their own arch; a loaded save is clamped to 24 hours from now.
- The other option was the game clock: fires would then pause with the game and speed up
  under "watch a year pass" (design 59), and two players could not agree on which fires are
  alight.
