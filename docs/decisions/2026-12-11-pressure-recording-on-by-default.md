# Compute pressure recording is on by default

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 19:35 UTC, on a card in the thread "Build the performance pressure signal" (option "On by default"); proposed by Claude Code (Fable 5.2)

## Context

`web-pressure-signal` (#4902, design 45, idea W5) records the machine's compute pressure
next to frame times. The rule that would step quality down on pressure
(`web-pressure-governor`, #4903) is to be built only if a week of recorded sessions shows
pressure rising before frame time does. Behind a flag, only links that carry the flag
record anything, so that week would never really start.

## Decision

The flag `web-pressure-signal` is on by default. `?flags=no-web-pressure-signal` turns it
off. Not chosen: keeping it flag-only; deciding later.

## Consequences

- Every visit in a browser with `PressureObserver` (desktop Chrome) sends
  `web.pressure.state` once a second while the page is visible, plus the transition
  counter and events. Elsewhere it does nothing. Nothing changes on screen and nothing
  changes quality.
- The week of data starts with the deploy of this change. `web-pressure-governor` (#4903)
  can be judged from about 2026-12-18, with the query in
  `docs/log/2026-12-11-web-pressure-signal.md`.
