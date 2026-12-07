# 0007. The star and day/night scheme is generated per world

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
`../design/02-star-and-day-night.md` describes three schemes: a central star with shadow squares, a ring that orbits its star, and artificial light. Paul considers all three valid.

## Decision
All three are supported. The scheme is part of each ring's spec and is chosen by generation, so different worlds have different skies. None is "the" scheme for the game.

## Consequences
- The light source is a pluggable part of the ring spec from the first line of code. This depends on decision 0004 (rings are parameterised).
- Generation must only pick schemes that are physically possible for the ring: shadow squares need a ring large enough to hold a star.
- Rendering, atmosphere and later gameplay (temperature, crops, navigation) ask the ring "what is the light here, now?" and never assume a sun that rises.
- Three schemes to build and tune instead of one. Order of building is still open (D2).
