# Players in a shared world are visible to each other by default

- Status: accepted
- Date: 2026-12-14
- Decided by: Paul (decision card, 00:18 UTC, option a of `docs/questions/2026-12-13-presence-default-visibility.md`)

## Context
In `/w/` every player started in `stealth`, so two players in one valley saw nothing of each
other unless both pressed **Go Public**. Presence is non-verbal: no names, no chat.

## Decision
In `/w/`, a player is visible by default as a nameless figure or light. One click hides them,
and that choice is remembered. Solo `/r/` stays network-silent.

## Consequences
- Task `web-presence-default-visibility` (#5908) sets the default and remembers the choice in the save registry.
- The threat model's agent rules still apply: agents' presence and data stay governed by design 39/40.
