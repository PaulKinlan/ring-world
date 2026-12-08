---
id: worldgen-notable-features
title: "Notable features: a ranked list of things worth reaching in every sector"
milestone: M1.6
wave: 6
package: packages/worldgen
owns:
  - packages/worldgen/src/features/**
  - packages/worldgen/workbench/features.html
  - packages/worldgen/src/worker.ts   # one new job case only
  - packages/worldgen/src/index.ts    # export lines only
depends_on: [contract-explore, worldgen-terrain, worldgen-overview]
critical_path: true
size: M
design: [20-core-loop.md, 03-procedural-generation.md, 15-province-themes.md]
---

## Goal

The generator says what is worth walking to. For any sector it returns a ranked list of
landforms and viewpoints, scored for notability, the same for every player. 20's density
rule is the test: from any dry point, something on the list is within about two minutes'
walk, and the best of a sector is good enough to drop a visitor in front of.

## Consumes

`Feature`, `SectorFeatures`, `FeatureKind`, the `genSectorFeatures` job and
`BUDGETS.sectorFeaturesMs` from `contract-explore`; `RingContext`, `sampleCoarse`,
`groundFor` and the height function as merged; `@arcward/rng` for seeded choices.

## Produces

- `sectorFeatures(ctx: RingContext, i: number, j: number): SectorFeatures`: pure and
  deterministic. Two scales in one list:
  - **Sector scale**: the few best landforms of the whole sector (tallest peak, deepest
    canyon, largest basin), found on a coarse lattice sized from the sector, never from the
    class name (a great-ring sector is thousands of km across).
  - **Walking scale**: a jittered grid with about 250 m spacing, generated only for the
    cell asked for, each cell keeping its best candidate if it scores above a floor.
    `featuresNear(ctx, pos, radiusM): Feature[]` returns them without building a whole
    sector.
- Score from the height field: prominence, rarity of the kind nearby, contrast with the
  surroundings; vistas score by how much of the arch and far ground an eye at 1.7 m sees.
  No feature under the sea or on a slope too steep to stand on.
- The worker answers `genSectorFeatures` with the sector-scale list.
- Workbench page: a top-down map of one sector with the ranked features labelled, and
  sliders for ring class and seed.

## Steps

1. Tests first: determinism (same ring key and sector give the same bytes); a feature
   never moves when a neighbouring sector is generated first; the density rule on 200
   random dry points over the five class presets (a feature within 250 m in at least 95%);
   every feature is standable; ids are unique in a sector.
2. Candidate finding and scoring at sector scale, then walking scale.
3. The worker job, with a benchmark for `sectorFeaturesMs` and `featureLookupUs`.
4. Flag `worldgen-notable-features`: draws debug markers at features near the player (a
   post and its score), so the list can be judged by eye on the preview.

## Definition of done

Tests and budgets pass; screenshots of the workbench for a small and a great ring in the
log; the flag shows markers on the preview URL.

## Out of scope

Names (`address-feature-names`), the atlas (`sim-atlas`), water features (shore and
waterfall kinds join when `worldgen-water-carve` has merged: a follow-up task), life and
builders' works.
