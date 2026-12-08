# First-person camera only

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice MV1 in `docs/design/21-player-movement-and-camera.md`: first person only, first
person with a third-person toggle (the recommendation), or third person by default.

## Decision
The game is played in first person only. There is no third-person view.

## Consequences
- No player model or animation is needed for the player's own view; a body for other
  players in multiplayer (22) is still needed later.
- Building (10) uses an in-world placement preview; gliding uses visible wing edges and
  a readout instead of an outside view.
- Photo mode keeps its free camera within about 50 m of the player, which can look back
  at the player.
