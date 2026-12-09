# @arcward/tool-models

Tools that turn a generated or imported mesh into the runtime model files the game loads.
Our own code, no engine (decision `2026-12-09-own-renderer-for-models`).

- **Layer:** 8. May depend only on packages of a lower layer (`@arcward/core`).
- **Tasks:** `tools-model-glb` (`src/glb/`), `tools-model-lod` (`src/lod/`),
  `tools-model-import-cli` (`src/cli.ts`, `src/manifest.ts`). See `docs/tasks/` and the
  matching GitHub issues. Each task owns only its own folder and its own lines in
  `src/index.ts`.
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.
- **No runtime dependency.** Validators and viewers are run by hand and recorded in the log.

## The runtime .glb subset (`src/glb/`)

`encodeModelGlb(mesh, masks, { lods? })` writes it, `decodeModelGlb(bytes)` reads it and
refuses anything else with a `GlbFormatError`, `bakeMasks(mesh)` makes the masks. The same
input always gives the same bytes. A file is valid glTF 2.0 binary with exactly:

| Part | What |
| --- | --- |
| bufferView 0 | Interleaved vertices, `MODEL_VERTEX_LAYOUT` byte for byte, stride 24 |
| `POSITION` | float32x3 at 0, metres; accessor min/max are the bounds |
| `_NORMAL_OCT` | snorm16x2 at 12, octahedral unit normal (`octEncode`/`octDecode`; WGSL in `octahedral.ts`) |
| `TEXCOORD_0` | unorm16x2 at 16, 0..1 |
| `_MASKS` | unorm8x4 at 20: material id, ambient occlusion (255 = open), edge wear (255 = worn), spare 0 |
| bufferView 1 | Indices, uint16 if the file has at most 65,535 vertices, else uint32. Levels of detail one after another, finest first |
| accessors 4.. | One index accessor per level of detail; the primitive draws level 0 |
| `meshes[0].extras.arcward` | `{ lods: [{ firstIndex, indexCount }], radius }`; ranges are in indices |

Axes are glTF's and nothing is flipped: right-handed, +y up, the model's nose along +z,
counter-clockwise front faces (decision `2026-12-09-model-placement-and-lod`). Material ids
are the fixed slots 0..7 of decision `2026-12-09-model-material-slots`; the writer refuses
any other id.

No materials, textures, images, samplers, colour attributes, morph targets, skins or
required extensions. Looks come from the material id and the province palette.

Mask baking welds vertices at the same position. Ambient occlusion: mean of how far each
neighbour rises above the vertex's tangent plane. Edge wear: the convex dihedral angle of
manifold edges as a fraction of 90°; concave and open edges do not wear.

## Check

`pnpm --filter @arcward/tool-models test`, `typecheck`, `lint`.
