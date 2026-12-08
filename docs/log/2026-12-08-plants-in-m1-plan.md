# 2026-12-08: trees and ground cover added to the M1 plan

Tool: Claude (Fable 5.2), the build-planning thread.

Paul decided in the flora and fauna thread that trees and ground cover go into the
first walkable prototype as scale markers (decision
`2026-12-08-trees-in-first-prototype`, PR 61). The plan listed life as out of M1.

## What changed

- Plan: M1 item 8, a "Plants in M1" part in section 7, two passes in section 8, a
  forest benchmark scene, the wave table (integration moves to wave 6) and the M3 line.
- Six new task files: `contract-plants`, `content-plant-species`,
  `worldgen-tree-shapes`, `worldgen-plants`, `render-trees`, `render-ground-cover`.
- `m1-integration` (not yet claimed) now waits for the two render tasks.

## Choices made here, open to correction

- M1 species are hand-written data files; the generated tree of life stays in M3.
- Instances are rank-sorted so thinning by distance is a prefix and nothing moves.
- Forest colour beyond 3 km and on the arch is left until after the M1 review.
- Cost: both critical chains grow by one task, and `render-trees` is large.

## Left to do

Create the six GitHub issues once this merges; do `contract-plants` after transport
(PR 53) merges.
