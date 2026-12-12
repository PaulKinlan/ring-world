# Fauna visual quality: high-detail procedural v2 with drop-in part-tagged `.glb` override slots

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul

## Context

`2026-12-08-creatures-procedural-first.md` established that fauna start procedural so living-ring work never waits on external modelling tools, while leaving room for authored parts later.

Close-up inspection of the first procedural fauna build (`packages/render/src/fauna/meshes.ts`, 998 triangles total across all 5 body plans combined, ~150–220 tris per creature, 6-sided hexagonal lofts, 4-sided limbs, and 100% flat-shaded unshared face normals) showed that creatures read as crude, faceted geometry up close — especially `construct` (`planId = 4`), which read as a disconnected floating hexagonal puck with sticks.

Paul reviewed the close-up capture and accepted **Option 1 (Hybrid)**: upgrade all 5 procedural body plans and their shading immediately so every species looks organic, coherent, and grounded up close, while also adding a drop-in part-tagged `.glb` override pipeline for hero species.

## Decision

Adopt the **Hybrid** fauna pipeline (extending `2026-12-08-creatures-procedural-first.md`):

1. **Close-up inspection workbench (`render-fauna-workbench`, `#5227`).** Maintain a standalone turntable workbench (`packages/render/workbench/fauna.html`) showing all 5 body plans (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) with camera zoom, orbit, sun/twilight lighting, gait speed, and LOD0/1/2 selection, with committed close-up Metal 3 before/after screenshots.
2. **Smooth-normal procedural mesh v2 (`render-fauna-meshes-v2`, `#5228`).** Replace the flat-shaded ~200-tri lofts with welded smooth-normal meshes (crease-angle splits for hard bevels/carapace/visor rims), baked per-vertex AO, body-space `(u, v)` coordinates, anatomical material region IDs (`0..7`), grounded `z = 0` feet for terrestrial species, and 3 distance LODs (`LOD0: 1,200–2,800` tris/species, `LOD1: ~450`, `LOD2: ~150`).
3. **Anatomical shading, contact shadows & LOD selection (`render-fauna-shader-v2`, `#5229`).** Upgrade `fauna.wgsl` and `FaunaPass` to shade species-specific surface micro-patterns (fur, feathers, iridescent scales, metallic chitin, brushed alloy + glass visor Fresnel + optic core), glossy eyes with sun catchlight, rim subsurface scattering, grounded contact shadows beneath terrestrial/low-hovering creatures, and distance LOD selection (`< 35 m` / `35–90 m` / `> 90 m`) within the `<= 0.25 ms` Metal 3 `gpu.fauna` p50 budget.
4. **Drop-in part-tagged `.glb` override pipeline (`fauna-glb-override-pipeline`, `#5230`).** Add an `@arcward/tool-models` fauna importer and runtime `FaunaPass` override hook so authored or AI-generated `.glb` meshes (Blender, CC0, Meshy, Tripo) can override any species/body plan while inheriting Arcward's procedural vertex-shader locomotion (`partId` `0..5` packed into the spare `_MASKS.a` byte, zero breaking change to `MODEL_VERTEX_LAYOUT`), contact shadows, and province palettes, with `+0 B` cold-boot overhead when absent.

## Consequences

- Every ring and every species immediately benefits from smooth, anatomically coherent close-up meshes, rich surface shading, and grounded contact shadows with zero external asset dependency.
- Hero `.glb` overrides can be dropped into `/assets/models/fauna/` incrementally without changing simulation, instancing, or animation code, and seamlessly fall back to the procedural v2 mesh when absent.
- Every future fauna visual change is verified up close in `packages/render/workbench/fauna.html` before landing.
