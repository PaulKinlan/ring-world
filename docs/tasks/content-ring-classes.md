---
id: content-ring-classes
title: "Ring class, star class and material data"
milestone: M1
wave: 1
package: packages/content
owns:
  - packages/content/**
depends_on: [core-contracts]
critical_path: false
size: S
design: [01-physics-and-scale.md, 02-star-and-day-night.md, 03-procedural-generation.md]
---

## Goal

Content as data (05 rule 5), found by folder scan (09): one JSON file per ring class,
star class, material and M1 province style.

## Consumes

`RingClass`, `StarClass` from `core`.

## Produces

- `src/ring-classes/{great,orbital,small,bishop,tuned}.json`: radius and width ranges,
  gravity range, allowed light schemes with weights (02 "Generation rules"), sector size,
  rim wall height range, tile pool size hints. Numbers from the table in 01.
- `src/star-classes/*.json`: luminosity range, colour (linear RGB), angular radius at the
  class's typical ring distance.
- `src/materials/*.json`: id, name, base colour, roughness (M1: water, sand, grass, rock,
  snow, foundation).
- `src/province-styles/*.json`: four to six styles for M1 (height amplitude, ridge
  weight, palette offsets) named after the concept sketches.
- `src/index.ts` loads them with `import.meta.glob('./<folder>/*.json', { eager: true })`
  and exports `ringClasses`, `starClasses`, `materials`, `provinceStyles`, sorted by
  id (determinism rule 4), plus a `validate()` used in tests.
- JSON Schemas for each folder, so a bad file fails CI with a clear message.

## Steps

1. Schemas and validation tests (every file valid; ids unique; material ids stable
   numbers; each ring class's ranges satisfy the formulas in 01: test spin speed and
   period against the 01 table within 1%).
2. Data files.

## Definition of done

Tests pass; adding a file needs no code change (test with a fixture folder).

## Out of scope

Biomes, life, themes beyond the M1 province styles.
