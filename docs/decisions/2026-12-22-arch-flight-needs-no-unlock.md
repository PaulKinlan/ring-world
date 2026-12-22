# Flying along the arch needs no unlock

- Status: superseded by [2026-12-22-arch-flight-is-earned](2026-12-22-arch-flight-is-earned.md)
- Date: 2026-12-22
- Decided by: Claude Code (arch flight thread), from Paul's request of 2026-12-22

## Context

`2026-12-08-explore-reward-survey-and-travel` makes travel something the player unlocks by exploring. On 2026-12-22 Paul chose an experience described as "point at any place overhead and fly there in one unbroken move". A flight that works only for places already visited would not be that.

## Decision

`?flags=arch-flight` can go to any place the player can see on the arch, from the first minute. The unlock rule keeps its meaning for fast travel, transit stations and travel between rings.

## Consequences

- Distance on one ring stops being a barrier. What the player finds there, and has to walk to, becomes the reward.
- Survival mode may want a price for the flight later (design 75). It has none now.
- Undoing this is one check in `apps/web/src/arch-flight/boot.ts`.
