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
presets: Record<'great' | 'orbital' | 'small' | 'tuned', RingOverrides>   // for the M1 picker
```

Rules: class chosen by weighted draw, then radius and width within the class's ranges;
circumference rounded to a multiple of `CIRC_QUANTUM_M`, radius recomputed from it; spin
speed `sqrt(g r)` and period from 01; light scheme by the rules in 02 (great → squares;
orbital and tuned → orbital, sometimes artificial; small → orbital or artificial);
plates' count and period give a day length within the class range; star luminosity and
ring radius coupled for a great ring (03). Impossible overrides are corrected to the
nearest valid value and returned in `corrected`, so the address bar can show what was
built (07).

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
