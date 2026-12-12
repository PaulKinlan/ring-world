---
id: render-fauna-shader-v2
title: "Anatomical fauna shading, procedural coat/scales/feathers/eyes, contact shadows, and LOD selection"
milestone: m3
wave: 15
package: packages/render
owns:
  - packages/render/src/fauna/fauna.wgsl
  - packages/render/src/fauna/pass.ts
  - packages/render/src/fauna/batch.ts
  - packages/render/src/fauna/pass.test.ts
  - packages/render/src/fauna/pass.browser.test.ts
depends_on: [render-fauna-meshes-v2]
critical_path: false
size: M
design: [12-living-world.md]
---

## Goal

Upgrade `fauna.wgsl`, `pass.ts`, and `batch.ts` to consume the v2 12-float vertex layout (`uvAoMat`) and 3-tier LOD atlas so all 5 fauna body plans render with species-specific surface detail, glossy eyes, rim subsurface scattering, grounded contact shadows, and distance LOD selection within `<= 0.25 ms` Metal 3 `gpu.fauna` p50.

## Consumes

`FAUNA_VERTEX_FLOATS = 12`, `FAUNA_MATERIAL_ID`, `FAUNA_LOD_COUNT`, `FAUNA_LOD_DISTANCES_M`, and `FaunaMeshAtlas.lodRanges` from `render-fauna-meshes-v2`.

## Produces

- Updated `fauna.wgsl` consuming `@location(2) uvAoMat`:
  - Species-specific procedural surface shading (coat mottling/stripes for `grazer`, feather sheen for `glider`, wet iridescent scales for `shoaler`, metallic chitin + seam glow for `burrower`, brushed alloy + glass visor Fresnel + crisp optic core for `construct`).
  - Glossy eyes with crisp sun catchlight and backlit rim subsurface scattering on thin ears/wings/fins (`membrane`).
  - Grounded contact shadow / ground AO disc beneath terrestrial and low-hovering fauna.
- Distance LOD0 (`< 35 m`), LOD1 (`35–90 m`), and LOD2 (`> 90 m`) bucketing and draw selection in `batch.ts` and `pass.ts`, plus optional `setLodOverride(lod: 0 | 1 | 2 | null)` hook for `workbench/fauna.html`.

## Steps

1. Wire `@location(2) uvAoMat` into `FaunaPass` vertex buffer layout and `fauna.wgsl`.
2. Implement per-material anatomical shading, baked AO modulation, eye specular, membrane SSS, and grounded contact shadows.
3. Add 3-tier distance LOD selection in `batch.ts` / `pass.ts` preserving zero-allocation steady-state packing and WASM/JS parity.
4. Verify WebGPU browser tests, close-up Metal 3 workbench & live-world screenshots, and `gpu.fauna <= 0.25 ms` p50.

## Definition of done

Tests pass on Node and Metal 3 WebGPU, close-up captures show smooth silhouettes, readable eyes/markings, and grounded contact shadows, and Retina High `gpu.fauna` stays `<= 0.25 ms` p50.

## Out of scope

Procedural mesh generation (`render-fauna-meshes-v2`) and `.glb` override importing (`fauna-glb-override-pipeline`).
