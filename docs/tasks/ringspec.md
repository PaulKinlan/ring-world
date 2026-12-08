---
id: ringspec
title: "Ring spec generation with physics coupling"
milestone: M1
wave: 2
package: packages/ringspec
owns:
  - packages/ringspec/**
depends_on: [rng, detmath, content-ring-classes]
critical_path: false
size: M
design: [01-physics-and-scale.md, 02-star-and-day-night.md, 03-procedural-generation.md, 07-world-addresses.md]
---

## Goal

Turn a ring name (or seed) and optional overrides into a complete, valid `RingSpec`.

## Consumes

`seedFromName`, `deriveSeed`, `Pcg32` from `rng`; `detmath`; `ringClasses`,
`starClasses` from `content`; `RingSpec`, `RingOverrides`, `CIRC_QUANTUM_M` from `core`.

## Produces

```ts
ringSpecFromName(name: string, overrides?: RingOverrides): { spec: RingSpec; corrected: RingOverrides }
ringSpecFromSeed(seed: Seed, name: string, overrides?: RingOverrides): { spec: RingSpec; corrected: RingOverrides }
ringKey(spec: RingSpec): RingKey
sectorSizeM(spec: RingSpec): number
presets: Readonly<Record<string, RingOverrides>>   // for the M1 picker: one per ring class in content, keyed by class id
```

Rules, all read from the class data in `content` (ring and star classes are open sets,
decision `2026-12-08-open-ring-classes`; this package never compares a class id with a
literal, so a new class is a new content file and no code change): class chosen by
weighted draw on `drawWeight`, then radius, width and gravity within the class's
`radiusM`, `widthM` and `gravityG` ranges; circumference rounded to a multiple of
`CIRC_QUANTUM_M`, radius recomputed from it; spin speed `sqrt(g r)` and period from 01;
light scheme by weighted draw over the class's `light` options (a `squares` option is
only valid where `starInside` is true), with plate count and day length inside that
option's ranges; rim wall height from `rimWallHeightM`; star luminosity and ring radius
coupled where `starInside` is true (03). `sectorSizeM(spec)` returns the class's
`sectorSizeM`. An override naming a class that is not in `content` is corrected to the
drawn class. Impossible overrides are corrected to the nearest valid value and returned
in `corrected`, so the address bar can show what was built (07).

## Steps

1. Tests: determinism (golden fingerprints of 50 named rings); every preset valid;
   physics invariants (circumference quantised, `spinMps`, `rotationS` consistent with
   01 formulas within 1e-9 relative); corrections (`light=squares` on a small ring
   becomes `orbital`, reported); 10,000 random names all produce valid specs.
2. Implement.

## Definition of done

Tests pass; a table of the four presets' derived numbers in the log, checked against 01.

## Out of scope

Provinces and terrain (`worldgen-terrain`); light maths (`light`).
