# Fly camera controls and sim tick rules

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "Same, fly toggle always on"); proposed by Claude (sim-core task)

## Context

Design 21 says the debug fly camera has a log speed scale from 1 m/s to 1,000 km/s, but
not how the controls map onto it. The sim-core task also leaves a few rules open that
later sim tasks (player-controller, survey-pointer) build on.

## Decision

- **Speed:** starts at 10 m/s. One wheel notch (100 px from `@arcward/input`) changes
  speed by a quarter of a decade, so 4 notches are a factor of 10 and 24 notches cover
  the whole range. Positive wheel (rolled away) is faster.
- **Directions:** forward and back follow where you look, pitch included; strafe is
  level; jump flies straight up and crouch straight down (along `h`). The move vector
  is limited to length 1, so diagonals are not faster. Run multiplies speed by 10.
- **Mode:** the fly toggle (F, pad Y) switches between walk and fly on its rising
  edge, always, with no flag needed in M1. `?flags=fly` only starts in fly mode. Main
  can also send `setMode`.
- **Scripted paths** (`followPath`) run on tick time (ticks × 1/60 s), not wall-clock
  time, so a benchmark path visits the same places on every machine. Look input is
  still consumed during a path (so render does not predict it), but it does not turn
  the view. A teleport ends a path.
- **First tick:** input totals that built up before the sim started (look, wheel) are
  taken as the baseline, not as movement.
- **Catch-up:** at most 5 ticks per wake-up; older time is dropped and counted as
  `sim.droppedMs`.

## Consequences

Players and agents can cross a meadow or a great ring with one control. If the steps
feel too coarse or too fine, change `NOTCHES_PER_DECADE` in `packages/sim/src/fly/fly.ts`.
