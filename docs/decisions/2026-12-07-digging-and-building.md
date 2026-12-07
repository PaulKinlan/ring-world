# Players can dig and build structures

- Status: accepted (the requirement); the approach in `../design/10-digging-and-building.md` is proposed
- Date: 2026-12-07
- Decided by: Paul

## Context
Open decision D4 asked how deeply the ground can be changed. Paul wants digging, and the ability to create new structures.

## Decision
The game supports digging and building. Proposed approach: the generated world stays a height field; terrain near the player is an editable volume; edits and placed structure parts are stored as changes per chunk; the ring's foundation material is an undiggable floor.

Depth (decided by Paul): digging goes all the way down to the ring structure. There is no shallower limit.

## Consequences
Terrain must sit behind an interface from the first line of code. A volume mesher and far level of detail for edited areas are added work for the survival phase. Supersedes the D4 recommendation of height field plus placed structures only.
