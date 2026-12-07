# 0009. All ring sizes are in the game, as ring classes

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
Open decision D1 asked how big the ring is: true great ring, small ring, tuned ring, or all of them as classes. Paul chose all of them.

## Decision
The universe contains great rings, orbitals, small rings and tuned rings. Class is part of each ring's spec and is generated per world, like the day and night scheme (0007).

## Consequences
- Confirms decision 0004 (rings are parameterised by a RingSpec), now accepted.
- Nothing may assume the ground is flat or that the far side is out of reach: small rings curve visibly and can be walked round.
- Rendering must work from 1,000 km radius to 150 million km radius. The step 3 prototype should show at least three classes.
- Which class a new player sees first is still open (D1).
