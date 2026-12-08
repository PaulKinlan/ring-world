# 2026-12-08 — render-surface-materials (#161)

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#161` (`render-surface-materials`, M1.5 Wave 7)
Branch: `antigravity/render-surface-materials-161` (branched from green `origin/main` `8189236` directly against `@arcward/core` and `assets/surfaces/`; staged as **draft** until `#152` `render-hifi-integration` merges to `main`).

## Architecture (strictly inside `owns`)

- `packages/render/src/terrain/materials/manifest.ts`: stable 13-surface index table matching `assets/surfaces/manifest.json`, baked frame-0 flat fallback averages (`SURFACE_DEFAULTS`), manifest validator (`parseSurfaceManifest`), `QUALITY_TIERS`-driven tier/layer selectors (`surfaceTierForQuality` → `1k`/`2k`, `surfaceMaxLayersForQuality` → `2`/`4`), `selectSurfaceFormat` (`bc` vs `fallback`), and `SURFACES_FLAG = 'surfaces'` helper.
- `packages/render/src/terrain/materials/ktx2.ts`: zero-dependency Web-stream (`DecompressionStream('deflate')`) Khronos KTX 2.0 header validator and mip inflater for 2D `VK_FORMAT_BC5_UNORM_BLOCK` (`bc5-rg-unorm`, `KTX_SS_ZLIB = 3` and `KTX_SS_NONE = 0`).
- `packages/render/src/terrain/materials/provinces.ts`: colour-free surface layer mapping tinted from `@arcward/content` base materials + `provinceStyles` `paletteOffsets` (all 6 authored province styles plus generic fallback), prioritized per-province streaming order, and 432-byte `packSurfaceUniforms` matching `SurfaceMaterialUniforms`.
- `packages/render/src/terrain/materials/weights.ts`: pure deterministic TypeScript mirror of `surfaceTriplanarWeights`, `surfaceTriplanarFactor`, `surfaceLayerWeights` (top-2 renormalized on `laptop`, 4 on `hero`), `surfaceHeightBlend`, `computeDetailFade`, `computeSnowFactor`, and `evaluateStrataTint`.
- `packages/render/src/terrain/terrain-material.wgsl` + `shader.ts`: single-include hybrid surface shader defaulting to collision-free `@group(3)` (alongside group 0 terrain pass, group 1 shadows `#156`, group 2 ambient `#158`; remappable to groups `0..3` via `terrainMaterialWgsl(group)`). Uses explicit gradients via `textureSampleGrad` captured once in uniform control flow, dual-scale rotated anti-tiling blending (`1×` fine + `0.23×` rotated macro fading to manifest averages far away), top-down planar on flats switching smoothly to Whiteout triplanar on steep cliffs (`cosStart = 0.78`, `cosEnd = 0.56`), warped horizontal sedimentary strata for banded provinces, per-layer progressive residency fallback (`layerStats[id].w`), and packed octahedral `normalRoughness` output.
- `packages/render/src/terrain/materials/library.ts`: synchronous `1×1` neutral fallback allocation on frame 0 with post-first-view async streaming (`startStreaming`) for BC5 KTX 2.0 (full mip chain, 4×4 block-aligned tail write sizes) or RGB8 PNG fallback (renormalized normal mipmaps and box-filtered height/roughness mipmaps), bounded concurrency, active-province prioritization, generation-guarded tier switching, `abort()`, and `destroy()`.
- `packages/render/src/terrain/materials/preview-shader.ts` & `tools/bench/gpu-checks/render-surface-materials.ts`: standalone ray-marched terrain preview and headless-by-default Chromium WebGPU check streaming the real committed `assets/surfaces/` 1K and 2K library and capturing `banded-reach`, `redwold`, and `blue-shelf` at `2 m`, `50 m`, and `1 km` (plus `2 m` flat baseline with surfaces disabled).

## Verification

- Pending CPU/Node tests, Linux CI, and Apple Metal 3 standalone streaming + capture inspection.
- Full integrated CDLOD terrain pass wiring (one include in `terrain.wgsl` + group 3 bind group in `terrain/pass.ts`) and real-GPU budget check (`laptop 1.8 ms`, `hero 2.2 ms` on `ref-first-light` and `ref-high-day`) await `#152` landing on `main`.
