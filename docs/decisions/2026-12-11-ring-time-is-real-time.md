# Every ring keeps real time, always

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 19:49 UTC, on a card in the thread "Plan and schedule all W and G ideas" (option "Real time, always"); proposed by Claude Code (Fable 5.2)

## Context

Issue #5052: the game clock restarts on every load, so events cannot be promised for a real
time. Question: `docs/questions/2026-12-11-ring-time-between-visits.md`.

## Decision

Each ring's clock follows the real clock, the same for everyone, in private and shared play
alike. Pause, speed and jump become a preview that the player leaves with "Return to now".
Not chosen: real time in shared worlds only; keeping the free clock and dropping
notifications.

## Consequences

- Design `docs/design/61-ring-time.md`; tasks `sim-ring-real-time` and `web-ring-real-time`.
- Notifications stay in the plan (W6 second half), after those two tasks.
- Agrees with `2026-12-11-signal-fires-burn-on-real-time`.
- A time in a link becomes a preview of that time, not the world's clock.
