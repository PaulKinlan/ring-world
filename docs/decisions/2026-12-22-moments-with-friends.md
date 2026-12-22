# Shared worlds have one sky, and moments between the people in them

- Status: proposed
- Date: 2026-12-22
- Decided by: not yet; proposed by Claude Code [claude]. Paul asked for the feature on 2026-12-22 ("All 4 of the ideas above are things I want"), not for these choices.

## Context

Design 79. Watching a dawn together needs the same dawn on both screens, people who can be seen
while they stand still, and a way to greet each other without words.

## Decision

- A `/w/` world always runs on ring time. A time in its link is dropped.
- Two gestures, a wave and a light, on keys `;` and `Shift+;` and as buttons, only while a person is
  near.
- A countdown and a line when dawn reaches people within 200 m of each other, and everyone there
  holds up a light.
- It is part of live presence in shared worlds, with no flag of its own. `no-live-presence`
  and `no-shared-worlds` turn it off.

Not chosen: starting everyone at a pretty time of day (each would have a different sky);
emoji or text; a panel listing who is here.

## Consequences

- An old `/w/` link that carried a time opens at now instead.
- Someone standing still sends one 44-byte pose every 4 seconds, where before they sent none.
  While anyone is connected and still, their region's Durable Object wakes at that rate.
