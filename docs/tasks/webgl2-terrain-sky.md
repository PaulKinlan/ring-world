---
id: webgl2-terrain-sky
title: "Implement WebGL2 curved ring arch sky pass and 64-slot heightmap terrain tile pass"
milestone: non-webgpu-mobile-fallback
wave: 63
package: packages/render-webgl2
owns:
  - packages/render-webgl2/src/sky/**
  - packages/render-webgl2/src/terrain/**
depends_on: [webgl2-backend-core]
critical_path: true
size: M
design: [78-non-webgpu-mobile-fallback.md, 01-physics-and-scale.md, 02-star-and-day-night.md, 04-rendering.md]
---

## Goal

Implement the two core world-rendering passes of `@arcward/render-webgl2`: Pass 1 (fullscreen
sky, star, Rayleigh/Mie horizon gradient, and curved overhead ring arch from `OverviewData`)
and Pass 2 (curved-ring terrain tile streaming and rendering from `TileData` using a 64-slot
LRU `TEXTURE_2D_ARRAY` cache and `@arcward/content` material palette).

Ratified by Paul Kinlan on 2026-12-20 (`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`,
Option A); ready for implementation once `webgl2-backend-core` lands.

## Consumes

- `packages/render-webgl2/src/frame/**` and `src/context/**` (`WebGl2Pass`, `FRAME_UNIFORMS_GLSL`,
  `compileProgram`, VRAM tracker)
- `@arcward/core` (`TileData`, `OverviewData`, `TILE_HEIGHT_SAMPLES`, `TILE_MATERIAL_SAMPLES`,
  `TILE_QUADS`, `RingSpec`, `GenJob`, `GenResult`)
- `@arcward/content` (`materials`)
- `@arcward/light` (uniform layout consumed by sky/arch shader for Schemes A/B/C)

## Produces

- `WebGl2SkyPass` (`packages/render-webgl2/src/sky/pass.ts`, `order: 10`):
  - Implements `uploadOverview(data: OverviewData)` matching `apps/web/src/integration/worldgen-link.ts`'s `OverviewTaker` duck type.
  - Depthless fullscreen triangle drawing curved ring arch, star disc, horizon gradient, and
    day/night lighting across Schemes A/B/C.
- `WebGl2TerrainPass` (`packages/render-webgl2/src/terrain/pass.ts`, `order: 20`):
  - Implements `setJobPool(pool)`, `preloadTile(tile)`, and `sampleResidentHeight(ts0, sOffsetM, uM)`
    matching `linkWorldgen`'s duck types.
  - 64-slot LRU `TEXTURE_2D_ARRAY` tile cache (`R32F` heights via core WebGL2 `texelFetch`,
    `RGBA8` baked sRGB `@arcward/content` material albedo+roughness, `RG8_SNORM` slopes; total
    VRAM `<= 3.5 MB`).
  - Shared static indexed grid mesh (`33×33` distant LOD, `65×65` near LOD0) with LOD skirts,
    camera-relative ring curvature displacement, sun + hemisphere shading, season tint, and
    exponential distance fog seamlessly matching `WebGl2SkyPass`'s horizon.

## Steps

1. Write Node unit tests for the 64-slot LRU tile pool, upload-per-frame throttling, CPU slope
   baking (`RG8_SNORM`), and `@arcward/content` material palette packing.
2. Implement `WebGl2SkyPass` GLSL ES 3.00 shaders and `OverviewData` texture uploader (`RGBA8`
   albedo + `R32F` height), verifying Scheme A/B/C daylight, twilight, and night rendering with
   zero depth writes.
3. Implement `WebGl2TerrainPass` tile scheduler (bound to `JobPool<GenJob, GenResult>`), static
   skirted grid VBO/IBO, and vertex/fragment GLSL ES 3.00 shaders using zero optional WebGL2
   extensions.
4. Add Chromium/SwiftShader browser tests rendering synthetic `OverviewData` + `TileData` tiles:
   assert non-blank sky/arch pixels, non-blank lit terrain pixels, zero `gl.getError()`, draw
   calls `<= 65` (`1` sky + `<= 64` terrain), and VRAM within budget (`<= 6 MB` combined for
   sky + terrain caches).

## Definition of done

- Node and Chromium/SwiftShader browser tests pass under `pnpm check`.
- Draw calls `<= 65` for sky + terrain combined; VRAM `<= 6 MB` for overview + 64-slot terrain
  cache; zero optional WebGL2 extensions used.
- `linkWorldgen` duck-type compatibility verified (`setJobPool`, `uploadOverview`,
  `sampleResidentHeight`).
- Context loss (`onContextLost` / `onContextRestored`) cleanly re-uploads cached `OverviewData`
  and marks resident terrain tiles dirty for re-upload.

## Needs a real GPU

- Measure terrain + sky GPU time and visual fog-to-arch seam on Samsung Android Chrome (Exynos /
  Xclipse), Adreno, and Mali devices before default-on rollout.

## Out of scope

- Volumetric clouds, cascaded shadows, GTAO, terrain detail PBR textures, grass/foliage, caves.
- Water rendering and instanced buildings/props (`webgl2-props-water`).
