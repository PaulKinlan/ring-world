---
id: contract-models
title: "Core contracts for 3D models: meshes, manifest, instances, budgets"
milestone: M2
wave: 13
package: packages/core
owns:
  - packages/core/src/models.ts
  - packages/core/src/models.test.ts
  - packages/core/src/budgets.ts   # additive model budgets only
  - packages/core/src/index.ts     # additive export only
depends_on: [core-contracts, contract-render-hifi]
critical_path: false
size: S
design: [04-rendering.md, 15-province-themes.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

The types every model task shares, written so that the nine tasks behind it can all start at once and meet only at these types. Decision `2026-12-09-own-renderer-for-models`: our own WebGPU renderer, no engine. Written by the planning thread.

## Consumes

`RingKey`, `Rgb`, `TileKey` and `BUDGETS` from `@arcward/core`. The colour-free rule of `2026-12-08-hybrid-surface-textures`.

## Produces

- `SourceMesh { positions: Float32Array; normals: Float32Array; uvs: Float32Array; materialIds: Uint8Array; indices: Uint32Array }`: what generator scripts return and the import tool reads. Metres, right-handed, +h up, origin at the model's base centre.
- `DecodedModel { positions: Float32Array; normalsOct: Int16Array; uvs: Uint16Array; masks: Uint8Array; indices: Uint32Array | Uint16Array; boundsM: ModelBounds }`: what the runtime reader returns and the pass uploads. `masks` is 4 bytes a vertex: material id, ambient occlusion, edge wear, spare. No colour anywhere.
- `MODEL_VERTEX_LAYOUT`: attribute names, formats, byte offsets and stride of the runtime file, as constants both the tool writer and the render reader use.
- `ModelId`, `ModelKind = 'prop' | 'ruin' | 'station' | 'craft'` with `MODEL_KIND_IDS` (never renumber), `ModelLod`, `ModelEntry`, `ModelManifest`, `MODEL_MANIFEST_VERSION = 1`.
- `MODEL_INSTANCE_STRIDE = 8` floats and named offsets: camera-relative x, y, z, yaw, scale, model index, tint seed, fade.
- `ModelSite { modelKind; pos: RingPos; yawRad; scale; seed }` and `ModelSites { key: TileKey; sites: ModelSite[] }`: what worldgen placement returns.
- `MODEL_LIMITS` per kind (triangles per LOD, at most 8 materials, at most 1 MiB a runtime file) and `BUDGETS.modelsGpuMs` (0.8), `modelLoadMs` (8), `modelsVramMb` (64), `modelSitesMs` (1 per tile).

## Steps

1. Tests first: ids stable and unique, layout offsets add up to the stride, limits for every kind, samples survive `structuredClone`.
2. Add `models.ts`, budget lines, export.
3. Whole-workspace `pnpm check`.

## Definition of done

- Strictly additive; whole-workspace typecheck, lint and tests pass.

## Out of scope

Animation, skinning, creatures. Textures. Any code that reads or writes a file.
