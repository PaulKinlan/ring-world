---
id: worldgen-tree-shapes
title: "Grow tree meshes from species rules"
milestone: M1.5
wave: 3
package: packages/worldgen
owns:
  - packages/worldgen/src/life/shapes/**
  - packages/worldgen/workbench/tree.html
  - packages/worldgen/src/index.ts   # export lines for this task only
depends_on: [contract-plants, content-plant-species, rng, detmath]
critical_path: false
size: M
design: [12-living-world.md, 03-procedural-generation.md]
---

## Goal

Turn a species' shape rules and a seed into a tree mesh, the same on every machine,
fast enough to make on demand in a worker.

## Consumes

`TreeMesh`, `TREE_VARIANTS`, `PlantJob` from `core`; `PlantSpecies` from `content`;
`hash2`/`hash3`/`toUnit` and seed derivation from `rng`; `detmath` for every sine,
cosine and power (determinism rules, plan section 3).

## Produces

- `growTree(species: PlantSpecies, speciesIndex: number, ringSeed: bigint, variant: number): TreeMesh`
  in `life/shapes/grow.ts`. Recursive branching from the `shape` block: each node
  spawns `branchesPerNode` children at `branchAngleDeg`, lengths scaled by
  `lengthRatio`, bent by `gravitropism`, for `levels` levels; trunk and branches are
  tapered tubes (8 sides on the trunk, down to 3 on twigs); leaves are cards, needles
  or fronds placed on the last two levels, shaped to the `crown` envelope.
- Level of detail 1 in the same buffers: the last branch level dropped and leaves
  merged into about a quarter as many larger cards, keeping the silhouette.
- `life/shapes/job.ts`: handles `genTreeMesh`, returns `treeMesh` with its arrays
  transferred. Found by the worker's handler glob (`./**/job.ts`, see
  `worldgen-terrain`). This task tests the handler directly; the test that a running
  worker serves it is in `worldgen-plants`, which depends on the worker.
- Limits: level 0 at most 6,000 triangles, level 1 at most 800.
- Workbench page: pick a species, a seed and a variant, and orbit the result.

## Steps

1. Tests first: same inputs give byte-identical buffers; different variants differ;
   every index is in range; normals are unit length; `heightM` is inside the species
   range; triangle limits hold for every species and variant; `attrs.y` is 0 at the
   base; golden fingerprints for each species, variant 0.
2. Implement, then the job handler and the workbench.
3. Bench in the package (`pnpm bench`).

## Definition of done

Tests and goldens pass; one variant grows in under 20 ms in a worker on a low-end
laptop (12, performance table); workbench screenshots of every species in the PR.

## Out of scope

Impostor textures and drawing (`render-trees`); wind (the shader uses `attrs.y`);
space colonisation and strangeness (M3).
