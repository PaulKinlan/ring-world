# 29. Leaving the ring and travel between rings

Status: **outline for later.** Choices LR1 to LR3 are open. Builds on 01 ("Leaving the
ring"), 03 (a universe of rings) and 13 (fast travel).

## The physics, briefly

- The floor moves at spin speed: 1,225 km/s on a great ring, 7 km/s on a small one (01).
  Anything let go beyond the floor or the rim keeps that speed in a straight line.
- So leaving is easy (open a door at the right place and you are thrown off), and
  **arriving is the hard part**: you must match the ring's speed.
- Inside the ring, moving spinward makes you heavier and anti-spinward lighter. On a
  small ring a tube going anti-spinward at 7 km/s cancels the spin and you float; fast
  trains here are spectacle as well as travel.

## Ways off the ring

| Route | How | Feel |
| --- | --- | --- |
| Rim ports | At the top of the rim walls, above the air. Ships launch along the spin and are already at ring speed | The main gateway; a natural place for a landmark city or ruin |
| Spin launch | Release from the outside of the floor; you leave at spin speed for free | Dramatic, one-way without a ship |
| Breaches | A hole in the floor (03) | Dangerous, accidental |
| Structures at the axis | Only on rings that have them (orbitals with hubs) | Optional, per ring style |

## In the star system

Once off the ring, the player is in the ring's star system: the star, the ring seen
whole for the first time, shadow plates (02), and other bodies. **Seeing the whole ring
from outside is the reveal** of the game and must be designed as a moment.

- Rendering: the whole ring at system scale comes from the same analytic sky
  description (04). Approaching uses the normal layers.
- Precision: system coordinates are 64-bit, centred on the star. A great ring's radius
  is about 1 AU, and 64-bit numbers still resolve millimetres at that range. Ring
  coordinates (21) take over near the ring.
- Flight: assisted. Matching speed and docking at a rim port is a short autopilot
  sequence, not a skill test (unless survival makes it one).

## Between rings

Rings are in different star systems (03). Light-years cannot be flown in real time, so
a jump of some kind is needed:

- **Builders' gates** at rim ports or in system space: instant, consistent with 13's
  recommendation for travel between rings.
- **Ships with a jump drive:** player-owned, a progression goal in survival.
- Either way, a jump loads another `RingSpec` (05) and the arrival is a short
  transition, then the new system.
- The universe map (03) shows systems you know about. Their names are generated (22
  covers name checks).

## Multiplayer

Each star system's space is a separate server area from the ring's regions (22). Jumps
are a hand-over to the destination, like fast travel.

## Open choices

**LR1. Travel between rings.**
- (a) Gates only.
- (b) Ships only.
- (c) **Gates first, ships later as a survival goal.** *Recommended:* gates are
  cheap and fit the builders' lore; ships add progression.

**LR2. Can players fly freely in system space?** Recommended: yes, with assisted flight,
once a ship is available. Early on, leaving the ring is a set journey (rim port to gate).

**LR3. First time off the ring.** Recommended: a designed moment, at a rim port, with
the first view of the whole ring.
