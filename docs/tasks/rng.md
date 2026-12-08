---
id: rng
title: "Seeds, hashing and random streams"
milestone: M1
wave: 1
package: packages/rng
owns:
  - packages/rng/**
depends_on: [core-contracts]
critical_path: true
size: S
design: [03-procedural-generation.md, 07-world-addresses.md]
---

## Goal

Deterministic seeds for the seed tree (universe → ring → province → tile → feature),
a fast 32-bit lattice hash for noise, and seeded random streams.

## Consumes

`Seed` from `core`.

## Produces

```ts
seedFromName(normalisedName: string): Seed            // 64-bit FNV-1a over UTF-8, then splitmix64 finaliser
deriveSeed(parent: Seed, ...path: (number | string)[]): Seed   // splitmix64 mixing of each path element
seed32(seed: Seed): number                            // fold to uint32 for per-sample hashing
hash2(seed32: number, x: number, y: number): number   // uint32; x, y are int32 lattice coords; Math.imul only
hash3(seed32: number, x: number, y: number, z: number): number
toUnit(h: number): number                             // uint32 -> [0, 1) as h / 2^32
class Pcg32 { constructor(seed: Seed); nextU32(): number; nextFloat(): number; range(lo: number, hi: number): number; pick<T>(xs: readonly T[]): T }
fingerprint64(bytes: Uint8Array): string              // 16 hex chars, used by golden tests everywhere
```

## Steps

1. Golden vector tests for every function (fixed inputs → fixed outputs, stored).
2. Statistical smoke tests: `hash2` over a 1024² grid has mean near 0.5 and no
   visible correlation between neighbours (chi-square on low bits); avalanche test.
3. Implement. BigInt only in `seedFromName`, `deriveSeed`, `Pcg32` state updates may use
   two uint32 halves instead if faster (measure).
4. Bench: `hash2` over 1M calls; target over 100M per second in V8 on a laptop.

## Definition of done

Tests pass in Node and Chromium; bench in log; `fingerprint64` documented as the one
digest golden tests use.

## Out of scope

Noise (task `noise`). Name normalisation (task `address`).
