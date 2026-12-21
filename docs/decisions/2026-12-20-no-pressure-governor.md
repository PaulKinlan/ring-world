# Quality does not step down on compute pressure; pressure stays recorded

- Status: accepted
- Date: 2026-12-20
- Decided by: Paul, 2026-12-20 18:59 UTC, on a card in the thread "Plan and schedule all W and G ideas" (option "Drop it, keep recording"); proposed by Claude Code [claude]

## Context

Choice CP1 of design 45. In a week of data no session showed pressure rising before a slow
frame (`docs/log/2026-12-18-week-of-compat-and-pressure-data.md`). Question:
`docs/questions/2026-12-18-pressure-governor.md`.

## Decision

Task #4903 `web-pressure-governor` is not built. `web-pressure-signal` stays on by default as
telemetry next to frame times. Not chosen: stopping the recording; building the governor.

## Consequences

- #4903 is closed as not planned. Its task file stays as a record.
- Design 45's rule is not in effect.
