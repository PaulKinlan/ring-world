---
id: render-fauna-meshes-v2
title: "Smooth-normal anatomical procedural fauna meshes and LOD0/1/2 atlas"
milestone: m3
wave: 15
package: packages/render
owns:
  - packages/render/src/fauna/meshes.ts
  - packages/render/src/fauna/types.ts
  - packages/render/src/fauna/fauna.test.ts
depends_on: [render-fauna]
critical_path: false
size: M
design: [12-living-world.md]
---

## Goal

Replace the flat-shaded ~200-tri 6-sided fauna lofts in `packages/render/src/fauna/meshes.ts` with smooth-normal, crease-split, anatomically coherent procedural meshes at 3 distance LODs (`LOD0: 1,200–2,800` tris/species, `LOD1: ~450`, `LOD2: ~150`) carrying baked per-vertex AO, body-space `(u, v)` coordinates, and anatomical material region IDs (`0..7`).

## Consumes

`packages/render/src/fauna/types.ts`, `packages/render/workbench/fauna.html` for close-up inspection.

## Produces

- Extended `FAUNA_VERTEX_FLOATS = 12` (`48 B`) vertex layout:
  - `@location(0) posTone`: `(x, y, z, tone [0..1])` (`+x` forward, `+y` right, `+z` up, normalized `bodyLength = 1.0`, grounded feet at `z = 0` for `grazer` and `burrower`).
  - `@location(1) normPart`: `(nx, ny, nz, partId)` (smooth/crease-split outward unit normal + `partId` `0..5`).
  - `@location(2) uvAoMat`: `(u, v, ao, materialId)` with `FAUNA_MATERIAL_ID = { body: 0, belly: 1, crest: 2, eye: 3, horn: 4, membrane: 5, emissive: 6, trim: 7 }`.
- `FAUNA_LOD_COUNT = 3`, `FAUNA_LOD_DISTANCES_M = [35, 90]`, and `FaunaMeshAtlas.lodRanges` (`5 plans × 3 LODs`, with `ranges` remaining the 5 LOD0 ranges for backwards compatibility with existing `pass.ts`).
- Full anatomical redesign of all 5 body plans (`grazer`, `glider`, `shoaler`, `burrower`, and cohesive ovoid `construct` with integrated beveled neck collar and zero disconnected floating geometry).

## Steps

1. Update `types.ts` with the 12-float vertex layout, `FAUNA_MATERIAL_ID`, and LOD atlas types.
2. Implement welded smooth-normal / crease-angle mesh builder with per-vertex AO, body UVs, and material IDs for all 5 plans across LOD0/1/2.
3. Verify outward CW winding, grounded `z = 0` feet, triangle budgets, finite attributes, and zero disconnected geometry in `fauna.test.ts`.
4. Visually verify close-up Metal 3 before/after screenshots of all 5 species in `workbench/fauna.html`.

## Definition of done

All 5 body plans pass unit tests at LOD0/1/2, stay compatible with `FaunaPass`, and show clean smooth silhouettes in close-up Metal 3 captures.

## Out of scope

Fragment shading upgrades, ground contact shadows, and GPU LOD draw dispatch (`render-fauna-shader-v2`), and `.glb` overrides (`fauna-glb-override-pipeline`).
