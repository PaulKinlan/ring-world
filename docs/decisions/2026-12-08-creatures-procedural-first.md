# Creatures are procedural first, with authored parts later

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
L2 in `docs/design/12-living-world.md` asked how creatures get their shape and animation:
fully procedural, an authored kit of parts, or procedural now with room for authored parts.

## Decision
Procedural now, parts later. Creature skeletons, skins and locomotion are generated in
code from lineage body plans. The skeleton format accepts authored parts (heads, shells,
frills) once a modelling pipeline exists.

## Consequences
No creature work waits on Blender or any other modelling tool. The skeleton and part
attachment format must be designed so authored parts can plug in without changing how
creatures are generated.
