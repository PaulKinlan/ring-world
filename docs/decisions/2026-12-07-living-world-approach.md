# Life is generated from a tree of life per ring

- Status: proposed
- Date: 2026-12-07
- Decided by:

## Context
Paul asked for a plan for generating flora and fauna. Life must be deterministic and
reproducible from a link (0008), vary with ring class, star and day scheme, cost little,
and leave room for survival and multiplayer. See `docs/design/12-living-world.md`.

## Decision
Proposed: each ring generates a biosphere of a few lineages from its seed; species are
lineage variants adapted to biomes; provinces pick assemblages of species by role.
Placement, size and anything that affects play are computed on the CPU with exact maths;
purely decorative detail may be generated on the GPU. Plants and creatures are
procedural first. Wild life is not saved; only player changes are.

## Consequences
Species generators are part of the world generator version and need golden tests.
Open choices L1 to L5 in section 12 are still Paul's.
