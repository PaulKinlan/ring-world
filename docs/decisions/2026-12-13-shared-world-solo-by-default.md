# Solo by default, with a clear way into the shared world

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (decision card, 23:35 UTC, option a of `docs/questions/2026-12-13-shared-world-entry.md`)

## Context
The default page is the untouched solo world `/r/`; the one public world per ring is at `/w/`.
The only way in was a "Copy /w/ invite link" in the presence pill.

## Decision
`/` stays solo. A visible "Explore with others" control (and the ring landing) moves the player
to the same place and time in `/w/`, shows how many explorers are on the ring, and goes back to
solo in one click.

## Consequences
- Task `web-shared-world-entry` (#5909) builds option (a).
- Landing in `/w/` by default can be revisited after the M4 exit gate (#5910).
