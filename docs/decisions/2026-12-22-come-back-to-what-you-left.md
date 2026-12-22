# The front page opens where a player left something

- Status: accepted
- Date: 2026-12-22
- Decided by: Paul, 2026-12-22 10:02 UTC, on a card in the thread "Give players reasons to return tomorrow" (option "Home, if they left something"); proposed by [claude]
- Question: [where does the front page open](../questions/2026-12-22-where-the-front-page-opens.md)

## Decision

The front page opens beside the player's most recent fire or grove. A player who has left neither gets a new ring, as before. Links to a ring are unaffected.

## Consequences

- The `day-thread` flag is on by default on solo rings, and the default-on ceiling goes from 73 to 74.
- `signal-fires`, `seed-carrying` and `ring-of-the-day` stay off as flags; the day thread loads them when there is something to show or the player asks.
- The rest of the behaviour (one offer in 20 hours, the note's lines, the one-week limit on a cold fire) is described in [design 79](../design/79-come-back-tomorrow.md) and can change without a new decision.
