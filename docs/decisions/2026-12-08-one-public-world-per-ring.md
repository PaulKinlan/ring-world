# One public shared world per ring

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice MP1 in `docs/design/22-multiplayer.md`: owner-created shared worlds (the
recommendation), one canonical public world per ring, or owner worlds first and a
public one later.

## Decision
Each ring has one canonical shared world that everyone joins. There are no separate
owner-created worlds.

## Consequences
- Every ring name is a potential shared world; cost follows use, because a region with
  no players and no edits has no running server and no stored data.
- There is no world owner, so the project moderates every shared world: claims,
  protected places around landmarks, stations and link landing points, rollback by
  player, rate limits, reports (22).
- Ring names typed into links are now names of shared worlds, so they never appear in
  public lists or previews without a filter.
- Single-player saves stay private and are not merged into shared worlds.
- How the shared world is addressed alongside the untouched `/r/` ring is open (MP5).
- Explore and survival can no longer be a world setting in shared worlds (27, S5).
