# Shared worlds sit beside the untouched ring at /w/

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
With one public shared world per ring (`2026-12-08-one-public-world-per-ring`), choice
MP5 in `docs/design/22-multiplayer.md` asked whether `/r/` links open that shared world
or keep showing the untouched generated ring.

## Decision
`/r/<ring>/...` always shows the untouched generated ring. The ring's shared world is at
`/w/<ring>/...`, with the same sector and position syntax.

## Consequences
- Every link keeps showing the same place, as promised in 0008, whatever players build.
- The game offers a one-click switch between the untouched ring and the shared world at
  the same spot.
- This replaces the earlier `/w/<id>` placeholder in `docs/design/07-world-addresses.md`.
