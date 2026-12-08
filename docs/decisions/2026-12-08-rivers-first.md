# Rivers are generated first and the terrain is carved to fit

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice WA1 in `docs/design/35-water.md`: generate rivers first and carve terrain to fit, or generate terrain first and trace rivers over it.

## Decision
Rivers and lakes are laid out first (great rivers from the builder layout, a drainage tree per province grown upstream from fixed border crossings, local streams by formula), and the height function is carved to agree.

## Consequences
- Water always runs downhill and every river reaches an outlet, by construction.
- Province border crossings and their bed heights are fixed at ring scale, so networks join without blending.
- worldgen needs a `water/` folder with the network, lakes, groundwater and valley carving, and a `waterAt` service beside `Ground`.
