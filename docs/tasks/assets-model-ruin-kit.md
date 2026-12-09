---
id: assets-model-ruin-kit
title: "Builder ruin kit, built by script: wall, tower, arch, plinth"
milestone: M2
wave: 14
package: tools/models
owns:
  - tools/models/generate/ruins/**
depends_on: [contract-models]
critical_path: false
size: M
design: [15-province-themes.md, 28-lore-and-discovery.md, 33-visual-target.md]
---

## Goal

The first things on the ring that say someone built it: four modular ruin pieces that combine, generated from a seed so every builder culture's ruins differ.

## Consumes

`SourceMesh`, `MODEL_LIMITS.ruin` from `@arcward/core`. Design 28 on mysteries that need no text.

## Produces

- `buildRuinPiece(kind: 'wall' | 'tower' | 'arch' | 'plinth', seed: number): SourceMesh`: proportions, taper, break pattern and panel lines vary with the seed; pieces share a 4 m module so they line up.
- Material ids for structure, panel, inlay and broken core.

## Steps

1. Tests first: closed surfaces, module alignment, different seeds give different silhouettes, same seed gives same bytes.
2. Build the four pieces.

## Definition of done

- Images of each piece for three seeds in the PR.

## Out of scope

Placing them in the world. Interiors. Importing into `assets/models/`.
