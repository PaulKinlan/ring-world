---
id: webgl2-props-water
title: "Implement WebGL2 ocean/inland water pass and simplified instanced building/prop pass"
milestone: non-webgpu-mobile-fallback
wave: 63
package: packages/render-webgl2
owns:
  - packages/render-webgl2/src/water/**
  - packages/render-webgl2/src/props/**
depends_on: [webgl2-backend-core]
critical_path: false
size: M
design: [78-non-webgpu-mobile-fallback.md, 10-digging-and-building.md, 35-water.md]
---

## Goal

Implement Pass 3 (alpha-blended ocean and inland water surface) and Pass 4 (simplified
instanced modular buildings and landmark/cairn beacons) in `@arcward/render-webgl2` so players
on non-WebGPU phones see seas, rivers/lakes, player-built structures, sidekick builds, and
world landmarks while staying within the 30 fps mobile budget.

Ratified by Paul Kinlan on 2026-12-20 (`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`,
Option A); ready for implementation once `webgl2-backend-core` lands.

## Consumes

- `packages/render-webgl2/src/frame/**` and `src/context/**` (`WebGl2Pass`, `FRAME_UNIFORMS_GLSL`,
  `compileProgram`, VRAM tracker)
- `@arcward/core` (`TileData` optional `waterSurface` / `waterKind`, `RingSpec`, `WebGl2Budgets`)
- Building SoA batch contract matching `apps/web/src/building/render-bridge.ts`
  (`BuildingRenderBatchPayload` duck type via `setBuildingBatch`)

## Produces

- `WebGl2WaterPass` (`packages/render-webgl2/src/water/pass.ts`, `order: 30`):
  - Implements `setWaterTile` / `clearWaterTiles` matching `linkWorldgen`'s `WaterTileTaker`
    duck type.
  - Renders wet tile surfaces (`TileData.waterSurface`) plus a curved datum sea plane
    (`h = WATER_LEVEL_M`) extending to the fog horizon.
  - Analytic 2-octave ripple normal, Schlick Fresnel sky tint, sun specular highlight, and
    horizon fog; depth test ON, depth write OFF, alpha blend ON (`<= 8` draw calls).
- `WebGl2PropsPass` (`packages/render-webgl2/src/props/pass.ts`, `order: 40`):
  - Implements `setBuildingBatch(batch)` and `setReducedMotion(reduced)` matching
    `apps/web/src/building/render-bridge.ts`'s `BuildingPassTaker` duck type.
  - Renders catalogued modular building parts and landmark beacons using shared low-poly
    geometric kit meshes via `gl.drawElementsInstanced`, hard-capped at `1,024` instances and
    `<= 7` draw calls per frame, vertex-lit with horizon fog and camera-relative ring curvature.

## Steps

1. Write Node unit tests for water tile mesh/slot management, building SoA-to-instance buffer
   packing (including `1,024`-instance distance-sorted cap and invalid/NaN guard), and VRAM
   accounting.
2. Implement `WebGl2WaterPass` GLSL ES 3.00 shaders, curved datum ocean skirt, and inland
   water surface overlay with zero optional WebGL2 extensions.
3. Implement `WebGl2PropsPass` low-poly procedural part meshes (box/wall/floor/column/ramp/roof/
   beacon archetypes mapped cleanly by `partKindId`), instanced attribute VAO (`vertexAttribDivisor`),
   and preview/patina tinting.
4. Add Chromium/SwiftShader browser tests verifying non-blank water pixels over a wet tile,
   visible instanced building boxes from a sample `BuildingRenderBatchPayload`, zero
   `gl.getError()`, draw calls `<= 15` combined (`<= 8` water + `<= 7` props), and VRAM `<= 6 MB`.

## Definition of done

- Node and Chromium/SwiftShader browser tests pass under `pnpm check`.
- Combined draw calls `<= 15` and VRAM `<= 6 MB` for water + props.
- `linkWorldgen` (`WaterTileTaker`) and `attachBuildingRenderBridge` (`BuildingPassTaker`)
  duck-type compatibility verified by tests.
- Context loss (`onContextLost` / `onContextRestored`) cleanly recreates static meshes,
  shaders, and re-uploads active building/water state.

## Needs a real GPU

- Verify alpha-blended water overdraw cost and instanced building visibility on Samsung Android
  Chrome (Xclipse), Adreno, and Mali GPUs during Wave 64 sign-off.

## Out of scope

- SSR / planar reflections, water caustics, waterfall spray particles, foam simulation.
- High-poly GLB models, fauna flocks, dense foliage/grass, dynamic shadows.
