# Explore mode rewards: survey atlas and travel unlocks

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice CL1 in `docs/design/20-core-loop.md`: what rewards a player before survival
exists. Options were a pure sandbox, survey and travel unlocks, or a light story chase.

## Decision
Explore mode rewards discovery with a per-ring atlas, survey tool upgrades found in
builders' sites, and new lines on the transit network from each station found.

## Consequences
- worldgen produces a notability score and ranked features per sector, and places
  survey upgrades and stations deterministically.
- sim needs an atlas component and discovery events; ui needs the atlas and survey readout.
- Survival later adds pressure to this loop rather than replacing it (27).
