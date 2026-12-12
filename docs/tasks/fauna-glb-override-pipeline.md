---
id: fauna-glb-override-pipeline
title: "Drop-in part-tagged .glb override pipeline and CLI importer for hero fauna"
milestone: m3
wave: 15
package: tools/models
owns:
  - tools/models/src/fauna-import.ts
  - tools/models/src/fauna-import.test.ts
  - packages/render/src/fauna/glb-override.ts
  - packages/render/src/fauna/glb-override.test.ts
  - apps/web/src/fauna/fauna-models.ts
  - apps/web/src/fauna/fauna-models.test.ts
depends_on: [render-fauna-meshes-v2]
critical_path: false
size: M
design: [12-living-world.md]
---

## Goal

Allow authored or AI-generated `.glb` meshes (Blender, CC0 packs, Meshy, Tripo) to drop in as hero overrides for any fauna species or body plan while inheriting Arcward's procedural vertex-shader locomotion, contact shadows, and province palette tinting, with `+0 B` cold-boot overhead when absent.

## Consumes

`MODEL_VERTEX_LAYOUT` (`@arcward/tool-models`), `decodeModelGlb`, and the v2 `FaunaPass` vertex/LOD contract (`render-fauna-meshes-v2`).

## Produces

- `tools/models/src/fauna-import.ts`: imports a standard `.glb`, normalizes orientation and scale (`+x` forward, `+z` up, grounded `minZ = 0`), packs `partId` (`0..5`) into the existing `_MASKS.a` spare byte (zero breaking change to `MODEL_VERTEX_LAYOUT`), bakes per-vertex AO, generates LOD0/1/2, and writes a validated Arcward fauna `.glb` + manifest entry.
- `packages/render/src/fauna/glb-override.ts`: converts decoded runtime fauna `.glb` buffers into `FaunaPass` LOD0/1/2 vertex/index payloads (`decodeFaunaGlbOverride`) with seamless fallback to procedural meshes when absent.
- `apps/web/src/fauna/fauna-models.ts`: lazy on-demand loader for `/assets/models/fauna/manifest.json` matching `craft-models.ts` (`+0 B` cold boot when absent or empty, zero 404 console spam).

## Steps

1. Implement and unit-test `tools/models/src/fauna-import.ts` (normalization, `_MASKS.a` `partId` packing, vertex AO bake, LOD0/1/2 emission).
2. Implement and unit-test `packages/render/src/fauna/glb-override.ts` converting decoded `.glb` meshes into `FaunaPass` v2 vertex/index buffers.
3. Implement and unit-test `apps/web/src/fauna/fauna-models.ts` for lazy manifest fetch and clean empty/missing fallback.

## Definition of done

Round-trip tests import a multi-part `.glb`, pack LOD0/1/2 + `partId` masks + baked AO, convert cleanly to `FaunaPass` buffers, and verify clean fallback when the manifest is empty or absent.

## Out of scope

Bundling third-party `.glb` assets in the repo or modifying `MODEL_VERTEX_LAYOUT`.
