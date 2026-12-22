# The arch flight is on for everyone, and is earned

- Status: accepted
- Date: 2026-12-22
- Decided by: Paul, 2026-12-22 15:23 UTC, on a card in the thread "Fly anywhere along the arch" (option "Turn it on, but it must be earned"); details proposed by [claude arch flight]

## Context

The arch flight was built behind a flag with no unlock (`2026-12-22-arch-flight-needs-no-unlock`). The card asked when it should be on for everyone. The option Paul chose reads: "Players unlock it by exploring first, like fast travel. I build the unlock, then turn it on."

Nothing in the game was earned by reaching landmarks yet: the sim's survey atlas, which records them, was off by default, and the `fast-travel` flag has no unlock.

## Decision

The flight is on by default. A player earns it by going to three landmarks, on any ring, once.

## Details that can change without a new decision

- Three landmarks, stood at and not only surveyed. A survey of the arch finds one on most taps, so counting surveys would earn the flight in seconds.
- Nearest landmark: a median of 33 to 99 m from dry land on every ring class, and 364 m on a banded cylinder. The shortest walk to three is a median of 400 to 460 m (1,000 m on a banded cylinder). A straight walk in a random direction almost never meets three in 1,500 m, so the page marks the next one with the gold ring.
- What is reached is read from the survey atlas that is already saved. There is no new save.

## Consequences

- `arch-flight` is on by default and brings the sim flag `atlas-reach`, so landmarks are now recorded for everyone. The default-on ceiling goes from 74 to 75.
- `atlas-reach` records only landmarks stood at, found by a worldgen worker. `sim-atlas` also records the ones surveyed, and looks them up in the sim.
- Undoing the unlock is `LANDMARKS_TO_EARN` in `apps/web/src/arch-flight/earn.ts`.
