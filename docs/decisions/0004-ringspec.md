# 0004. Rings are parameterised by a RingSpec

- Status: accepted (by decisions 0007 and 0009, which require it)
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul leans to a Niven-style ring but wants to explore, and wants a universe of varied rings.

## Decision
No code assumes a ring size, star position or day mechanism. All of it comes from a RingSpec generated from the star system's seed.

## Consequences
Niven-scale rings, orbitals and small rings share one engine. Slightly more abstraction up front. D1 and D2 become "which preset first" instead of "which engine".
