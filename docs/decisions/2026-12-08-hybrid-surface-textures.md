# Surfaces: scanned detail, generated colour

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card in the "Raise the graphics to a stunning standard" thread)

## Context
Close-up ground is where procedural worlds most often look synthetic. The options were a
hybrid (scanned detail, generated colour), fully procedural surfaces, or authored colour
texture sets per province.

## Decision
Hybrid. A small library of scanned CC0 surfaces (rock, sand, soil, bark, moss, ice and a
few more) is used as greyscale height, normal and roughness detail, tinted and mixed per
province by generation. About 20 to 40 MB, streamed after first view.

## Consequences
Tasks `assets-surface-library` (curation, licences, packing) and
`render-surface-materials` (height-blended, triplanar, tinted layers). Every source must
be CC0 and recorded beside the files (AGENTS.md rule 5). Colour textures are not used:
colour always comes from the world, so provinces stay alien and varied.
