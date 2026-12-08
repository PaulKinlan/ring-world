---
id: assets-surface-library
title: "Scanned CC0 surface library: curation and packing"
milestone: M1.5
wave: 5
package: assets/surfaces
owns:
  - assets/surfaces/**
  - tools/surfaces/**
depends_on: [repo-scaffold]
critical_path: false
size: M
design: [33-visual-target.md, 34-rendering-pipeline.md, 15-province-themes.md]
---

## Goal

The detail half of the hybrid surface decision (`2026-12-08-hybrid-surface-textures`): about twelve scanned CC0 surfaces, stored without colour, packed small and ready to stream.

## Consumes

The province material sets in 15; nothing from code.

## Produces

- A curated list in `assets/surfaces/README.md`: per surface its source (CC0 only, for
  example ambientCG or Poly Haven), licence, original resolution and why it was chosen.
  Starting set: rock (layered, broken, smooth), scree, sand, dry soil, wet mud, moss,
  bark (two), ice, salt crust, pebbles.
- `tools/surfaces/pack.ts`: converts each to greyscale height, normal (two channels) and
  roughness at 2K and 1K, writes BC-compressed KTX2 with an uncompressed fallback, and a
  manifest with the average colour-free statistics (mean height, mean roughness) that
  the far-distance blend uses.
- Total download at 1K under 12 MB, at 2K under 40 MB.

## Steps

1. Choose and record sources; check every licence is CC0.
2. Write and run the packer; commit outputs with the script beside them (AGENTS.md rule 5).

## Definition of done

- Every file has its source and licence recorded; sizes within limits; the packer reproduces the outputs.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check assets-surface-library` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Nothing beyond a visual check in `render-surface-materials`. State that in the pull request.

## Out of scope

Shading with the library (`render-surface-materials`). Colour textures: colour always comes from generation.
