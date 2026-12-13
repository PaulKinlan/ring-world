# Prototype #1 Slice 1B: Wire Amortized Toroidal Terrain Material Clipmap into TerrainPass (`Refs #5376, Refs #4722`)

## Summary

Integrated the 4-level toroidal terrain material clipmap (`packages/render/src/terrain-clipmap/`) into `TerrainPass` behind an opt-in flag (`materialClipmap?: boolean`, default `false`, plus runtime `setMaterialClipmap(enabled: boolean)`):

- **Zero overhead when off (`materialClipmap: false`, default bare `/`):** allocates zero textures/buffers/pipelines/bind-groups and leaves `TERRAIN_SHADER_WGSL` / `TERRAIN_SHADER_F16_WGSL` completely untouched.
- **Amortized compute baking (`terrain-baker.wgsl`, `terrain-planner.ts`):** samples real `GpuTileCache` height/slope/material arrays (`@group(0)`) + `@group(1)` `SurfaceLibrary` detail (`evaluateTerrainSurfaceGrad` when `surfaces` is active, M1 + seasonal tint/snow fallback when `surfaces` is off, suppressed seabed handling) into `<= 8` dirty `64x64` blocks/frame (`rgba8unorm` sRGB albedo+roughness & octahedral local normal+cavity+flags), with `0` GPU dispatches once stationary.
- **Clipmap fragment shader variant (`terrain-sample.wgsl`, `terrain-clipmap-fs.wgsl`, `terrain-shader.ts`):** replaces multi-layer `@group(3)` surface fetches, triplanar loops, and 5-tap `sampleMatFootprint` in `fsClipmap` with 2-texel validated toroidal clipmap reads (`sampleTerrainClipmapPass` with 256-bit per-level block residency masks) while preserving dynamic `ambientAt` GTAO, `shadowAt`/`shadowAtFar`, wet shoreline rims, water specular/far ocean reflections, window/dig cutouts, and rim face megastructure shading, plus analytical far fallback in `fsClipmapFar` beyond `4 km`.
- **Great-ring precision:** `TerrainClipmapPlanner` maintains an `8192 m`-quantized floating clipmap origin with zero-invalidation quantum shifts when `(C % 8192) === 0`, plus selective invalidation on finer-LOD tile uploads (`level <= 3`), surface streaming updates, province/season changes, and quality switches.

## Checks

### Off-GPU Strict Check (`TURBO_FORCE=true pnpm check --strict --browser=none`)
- Pending run on current branch.

### Metal 3 Browser & `ABBAABBA` Paired Benchmark (`[chromium-slot]` Pending)
- Pending `[chromium-slot]` turn for:
  - `terrain-pass-clipmap.browser.test.ts` + `packages/render/src/terrain/` WebGPU validation (`0` GPU errors)
  - Paired `ABBAABBA` comparing `materialClipmap=false` vs `materialClipmap=true` on `macbook-into-the-ground-high`, `macbook-coastal-high`, `macbook-great-bare-high` (target: `gpu.terrain` `-35%+`)
  - `17/17` `visual.test.ts` parity
  - `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`
