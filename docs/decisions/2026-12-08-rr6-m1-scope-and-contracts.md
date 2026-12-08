# M1 scope is frozen; the planning thread stewards the shared contracts

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card RR6)

## Context
Question `docs/questions/2026-12-08-rr6-m1-scope-and-contracts.md`, from finding 6 of
`docs/reviews/2026-12-08-agent-readiness-review.md`.

## Decision
M1 is the set of tasks in `docs/tasks/` on 2026-12-08. New systems (the graphics uplift, trees, water, open-ended ring classes) go to a next milestone, M1.5 "it looks right", unless Paul swaps something out of M1 for them. The planning thread is the steward of `@arcward/core`: additive changes (a new optional field, a new message type) may merge at any time; breaking changes are batched into one window at each wave boundary, with the whole workspace type-checked. Before a wave opens, the steward checks each of its task files against the code that actually merged.

## Consequences
Trees in the first prototype (decision L5, `2026-12-08-trees-in-first-prototype`) are scheduled in M1.5, straight after M1, not inside it; the card Paul answered said so. Tasks already filed and in progress on 2026-12-08, such as `trace-cli`, stay. The planning thread adds the M1.5 milestone to the plan and tells the graphics, water and living-world threads.
