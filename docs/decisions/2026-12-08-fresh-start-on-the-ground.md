# A fresh start opens straight onto the ground

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice O1 in `docs/design/31-onboarding.md`: start on the ground at a chosen viewpoint,
or with a short descent from the rim or from orbit.

## Decision
A fresh start puts the player straight onto the ground at a top-ranked viewpoint, at a
time chosen so that a dawn or a shadow edge passes within the first minutes.

## Consequences
- worldgen picks the start point from its ranked vistas (20) and the time from the day
  and night model (02).
- No opening cinematic is built. A descent can still be added later as a separate moment.
