---
id: contract-cylinder-light-sources
title: "Core contract for a cylinder's physical light sources"
milestone: M6
wave: 6
package: packages/core
owns:
  - packages/core/src/cylinder-light.ts
  - packages/core/src/cylinder-light.test.ts
  - packages/core/src/ring-spec.ts   # additive optional `lightSources` field only
  - packages/core/src/index.ts       # additive export only
depends_on: [core-contracts]
critical_path: false
size: S
design: [02-star-and-day-night.md, 36-oneill-cylinders.md]
---

## Goal

The shared types the cylinder light sources build on, so that the light package, the render passes and the ring spec generator can meet at one contract (decision `2026-12-10-cylinder-light-sources`).

## Consumes

`RingSpec` from `@arcward/core`.

## Produces

- `cylinder-light.ts`: the `SunThroughWindows` and `AxialLine` source types, the `CylinderLightSource` union and an `isCylinderLightSource` guard.
- An optional `lightSources` field on `RingSpec`, used only by closed cylinders.

## Steps

1. Tests first: the guard accepts well-formed sources, survives `structuredClone` and rejects bad kinds, phases, strip counts and tilts.
2. Add `cylinder-light.ts`, the optional field and the export.
3. Whole-workspace `pnpm check`.

## Definition of done

- Strictly additive: nothing renamed or removed, the new field optional, and a ring spec without it behaves exactly as today.
- Whole-workspace typecheck, lint and tests pass. Reviewed by the planning thread before merge, as for every `packages/core` change.

## Out of scope

Modelling the sources (`packages/light`), the ring spec generator choosing them, and any shader or render work.
