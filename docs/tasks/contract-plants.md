---
id: contract-plants
title: "Contracts for plants: placement tiles, tree meshes, jobs and pass order"
milestone: M1.5
wave: 2
package: packages/core
owns:
  - packages/core/src/plants.ts
  - packages/core/src/plants.test.ts
  - packages/core/src/index.ts
  - packages/core/src/render-pass.ts
  - packages/core/src/messages.ts
  - packages/core/src/messages.test.ts
  - docs/plan/2026-12-08-implementation-plan.md   # the section 5 sketch only
depends_on: [core-contracts, transport, contract-gen-jobs]
critical_path: false
size: S
design: [12-living-world.md, 14-threads-and-workers.md]
---

## Goal

The shared types that let plant data, world generation and rendering be built at the
same time (decision `2026-12-08-trees-in-first-prototype`). One `contract` PR, done by
the coordinating thread, before any plant task starts.

## Consumes

`TileKey`, `RingKey`, `MaterialId`, the job envelope of `@arcward/transport`
(`JobPool`), `PASS_ORDER`.

## Produces

In `packages/core/src/plants.ts`, exported from the package entry:

```ts
/** Plants are placed per tile at this level: 256 m tiles. */
export const PLANT_TILE_LEVEL = 2;
/** Floats per placed plant in PlantTile.instances. */
export const PLANT_INSTANCE_FLOATS = 8;
/** Offsets in one instance: metres from the tile's (s, u) corner, height above the datum,
 *  yaw in radians, uniform scale, index into the ring's species list, shape variant, tint 0..1. */
export const PLANT_FIELD = { ds: 0, du: 1, h: 2, yaw: 3, scale: 4, species: 5, variant: 6, tint: 7 } as const;
/** Shape variants generated per species. */
export const TREE_VARIANTS = 4;

export interface PlantTile {
  key: TileKey;              // level is PLANT_TILE_LEVEL
  ringKey: RingKey;
  count: number;
  /** count × PLANT_INSTANCE_FLOATS, transferred. Sorted by rank: any prefix is a valid,
   *  evenly thinned subset, so distant levels of detail draw the first N and nothing moves. */
  instances: Float32Array;
}

export interface TreeMesh {
  species: number;           // index into the ring's species list
  variant: number;           // 0 .. TREE_VARIANTS - 1
  /** Two levels of detail in one buffer: lod 0 full, lod 1 simplified. */
  positions: Float32Array;   // xyz, metres, origin at the base of the trunk, +y up
  normals: Float32Array;     // xyz
  /** Per vertex: x = 0 bark, 1 leaf; y = sway weight 0..1 (0 at the base). */
  attrs: Float32Array;
  indices: Uint32Array;
  lods: readonly [{ first: number; count: number }, { first: number; count: number }];
  heightM: number;
  radiusM: number;
}

export type PlantJob =
  | { kind: 'genPlants'; ringKey: RingKey; key: TileKey }
  | { kind: 'genTreeMesh'; ringKey: RingKey; species: number; variant: number };
export type PlantJobResult =
  | { kind: 'plants'; data: PlantTile }
  | { kind: 'treeMesh'; data: TreeMesh };
```

Also in this PR: `PASS_ORDER` gains `trees: 220` and `groundcover: 240` (after
terrain, before atmosphere), and `PlantJob` and `PlantJobResult` join the worldgen job
unions in `messages.ts`. All of this is additive, so it may merge at any time
(decision `2026-12-08-rr6-m1-scope-and-contracts`). The reshaping of the existing job
messages is separate M1 work: task `contract-gen-jobs`.

## Steps

1. Tests: field offsets are distinct and below `PLANT_INSTANCE_FLOATS`; pass orders stay
   strictly increasing; `isMessage` still accepts every message kind.
2. Types and constants; update the plan's section 5 sketch to match.

## Definition of done

`pnpm check:all` passes; transport's tests still pass against the reshaped messages.

## Out of scope

Creatures, the ecology grid and any species data (`content-plant-species`).
