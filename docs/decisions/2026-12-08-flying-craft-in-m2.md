# Flying craft join the plan: suit boost, flycycle and personal ship in M2

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card, 18:35 UTC: "Add all three as planned M2 work")

## Context
The recorded movement decision was walk plus a glider (MV2, design 21). Issue #331
proposed three tiers of personal craft, and Antigravity wrote the task
`sim-flycycle-and-boost` (PR 532). A new way of moving changes the game, so the planning
thread held the task and put the choice to Paul as a card.

## Decision
Suit boost, flycycle and personal ship are planned M2 work, built behind `?flags=craft`
alongside the glider. Task: `docs/tasks/sim-flycycle-and-boost.md`.

Not chosen: flycycle and boost without the ship; keeping it an unplanned prototype
(the planning thread's recommendation); no vehicles.

## Consequences
- The glider decision stands; craft are added to it, not a replacement.
- Tuning constants and the hover model in the task stay provisional until Paul has
  played it.
- Nothing turns on by default until it has been tried behind the flag.
- The personal ship reaches above the atmosphere, so it must be reconciled with design 29
  (leaving the ring) before any travel between rings is built on it.
- Input, UI and render work for craft need their own task files.
