---
id: topopolis-heavens-river
title: "Heaven's River: a topopolis ring class with meandering rivers"
milestone: M6
wave: 6
package: packages/worldgen
owns:
  - packages/worldgen/src/terrain/**
  - packages/worldgen/src/water/carve/**
  - packages/content/src/ring-classes/**
  - apps/web/src/flags/topopolis.ts
depends_on: []
critical_path: false
size: L
design: [01-physics-and-scale.md, 03-procedural-generation.md, 36-oneill-cylinders.md]
---

## Goal

Add a Heaven's River class: a very long, narrow closed habitat (a topopolis) whose interior is crossed by four meandering rivers and closed at each end by a mountain barrier. It is a ring class chosen by ring spec, built behind a flag, and no existing `/r/<ring>` world changes.

## Consumes

- No `packages/core` change: `WorldGeneratorId` and `RingClass` are open strings, so the class is a content file (`@arcward/content` `ring-classes/topopolis.json`) and the generator id `topopolis-v1` is registered in `@arcward/worldgen`. If a `KnownWorldGenerator` entry is wanted for documentation, that is a one-line additive `contract` pull request on its own.
- The closed-end model from section 36 (`ends: 'caps'`), reused for the end barriers.

## Produces

- A ring class entry in `@arcward/content` with its proportions and presets.
- A terrain layer that carves four non-crossing meandering river courses along the long axis and raises mountain barriers at the ends, in `@arcward/worldgen`.

## Steps

1. Content entry and generator registration, following how `oneill-habitat-v1` is registered.
2. Tests first: the rivers never cross, stay inside the walls, and are deterministic for a given seed; ring classes other than this one produce bit-for-bit the same terrain.
3. Terrain and carve layers behind the generator id, then the flag.

## Definition of done

- `pnpm check` passes; the golden terrain tests for every existing class are unchanged.
- Visible behind `?flags=topopolis` on the preview URL, with before and after screenshots of the reference views.

## Out of scope

- Spin and rotating-frame physics (task `spin-gravity`).
- Any change to the default ring or to existing generators.
