# The glider is the signature traversal

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice MV2 in `docs/design/21-player-movement-and-camera.md`: glider, jet pack or climbing
as the main way to get around after walking.

## Decision
The glider is the signature traversal. It is found early and rides rising air from
ridges, cliffs and weather.

## Consequences
- Weather (23) must provide lift: rising air over ridges and at terminator bands, near the player.
- Coriolis is applied to gliding flight on small rings (21).
- Streaming (24) needs look-ahead that grows with glide speed and height.
- A jet pack and climbing are not ruled out, but they are not the main traversal.
