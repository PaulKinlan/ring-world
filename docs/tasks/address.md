---
id: address
title: "World URLs and sector words"
milestone: M1
wave: 1
package: packages/address
owns:
  - packages/address/**
depends_on: [core-contracts]
critical_path: false
size: M
design: [07-world-addresses.md]
---

## Goal

Parse and format world addresses exactly as 07 specifies, including the reversible
pronounceable sector names.

## Consumes

`WorldAddress`, `RingOverrides`, `RingClass`, `StarClass` from `core`.

## Produces

```ts
normaliseRingName(input: string): string            // lowercase, spaces -> '-', drop punctuation, collapse '-'
parseAddress(pathAndQuery: string): WorldAddress | { error: string }
formatAddress(a: WorldAddress): string              // canonical: params only when non-default, fixed order t, look, alt, gen, then overrides, then flags
encodeSector(i: number, j: number): string          // grid index -> 'tavu-mirel'; reversible
decodeSector(name: string): [number, number] | null
randomRingName(rand: () => number): string          // two or three pronounceable words, for "New world"
```

Sector grid: the sector index along the ring `i` is in `[0, 2^32)`, across `j` in
`[0, 2^16)`. Each word is built from a fixed syllable table (consonant + vowel pairs,
chosen to avoid rude or confusing results; document the table), enough syllables to
cover the range, with a 4-bit check value folded in so typos are detected.

## Steps

1. Tests: round trips `parse(format(a)) == a` over a property-based sweep;
   `decode(encode(i, j)) == [i, j]` for edge values and 100k random values; canonical
   ordering; examples from 07 parse; overrides `day=30h`, `day=3d`, `class=great`;
   rejects (and corrects) impossible combinations is **not** here (that is `ringspec`).
2. Implement with no dependencies beyond `core`.
3. Note how sector size per ring class is chosen (input from `ringspec`): this package
   only maps between indices and words and between km offsets and strings.

## Definition of done

Tests pass; examples from 07 included as tests; log file.

## Out of scope

Turning a name into a seed (`rng.seedFromName`), and the URL bar updates (`app-shell`).
