---
id: contract-models
title: "Core contracts for 3D models: manifest, colour-free channels, budgets"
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

The types every model task shares, so the import tool, the loader and the material shader can be built in parallel. Follows decision `2026-12-09-own-renderer-for-models`: our own WebGPU renderer, models in glTF binary (`.glb`), no engine dependency.

## Consumes

`RingKey`, `Rgb`, `Quality` and `BUDGETS` from `@arcward/core`. The colour-free rule of `2026-12-08-hybrid-surface-textures`.

## Produces

In `packages/core/src/models.ts`, types and constants only:

- `ModelId` (string, the folder name under `assets/models/`), `MODEL_MANIFEST_VERSION = 1`.
- `ModelLod { level: 0 | 1 | 2; triangles: number; file: string; byteLength: number; sha256: string }`.
- `ModelEntry { id; kind: ModelKind; lods: ModelLod[]; boundsM: [number, number, number, number, number, number]; materials: number; source: string; licence: string }` and `ModelManifest { version; models: ModelEntry[] }`.
- `ModelKind = 'prop' | 'ruin' | 'station' | 'craft'` as an open list with `MODEL_KIND_IDS` (never renumber, only add).
- The vertex layout the runtime file uses, as named constants: position (float32 x3), octahedral normal (snorm16 x2), uv (unorm16 x2), and one colour-free mask word (unorm8 x4: material id, ambient occlusion, edge wear, spare). No baked colour anywhere.
- `MODEL_LIMITS`: per-kind ceilings checked by the import tool (triangles per LOD, materials, file bytes). First values: `prop` 20,000 / 5,000 / 1,000 triangles, `craft` 40,000 / 10,000 / 2,000, `ruin` and `station` 80,000 / 20,000 / 4,000; at most 8 materials; runtime file at most 1 MiB per LOD.
- Budgets added to `BUDGETS`: `modelsGpuMs` (0.8 laptop at 1080p), `modelLoadMs` (8, one model decoded and uploaded in the render worker), `modelsVramMb` (64 laptop).

## Steps

1. Write `models.test.ts` first: ids stable and unique, limits present for every kind, a manifest sample survives `structuredClone`, budgets defined.
2. Add `models.ts`, the budget lines and the export.
3. Run whole-workspace `pnpm check`.

## Definition of done

- Strictly additive: no existing export changes.
- Whole-workspace typecheck, lint and tests pass.
- The planning thread merges it (core contract).

## Out of scope

Animation, skinning and creatures (their own contract when 12 needs them). Compressed textures. Any code that reads a file.
