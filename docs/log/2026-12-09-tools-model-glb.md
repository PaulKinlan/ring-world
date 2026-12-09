# 2026-12-09 tools-model-glb (#1097)

Claude Code, Opus 5.5, thread "Build glTF/GLB model tool".

- 05:03 UTC claimed #1097. `contract-models` (#1095, PR 1089) is not merged yet, so the
  models types are mirrored locally in `tools/models/src/glb/contract-mirror.ts` until it
  lands (AGENTS.md, "Stage downstream tasks in parallel with local mirrors").
- Wrote `encodeModelGlb`, `decodeModelGlb` and `bakeMasks` in `tools/models/src/glb/`, tests
  first with a cube and a UV sphere built in the test (`test-meshes.ts`): round trip within
  quantisation error (octahedral normals < 1e-3 rad, uvs within half a unorm16 step,
  positions and masks exact), byte-identical second run, 16/32-bit index switch, three
  levels of detail as ranges of one index buffer, and 14 kinds of malformed file rejected.
- Format choices (written in `tools/models/AGENTS.md` so `render-model-reader` (#1100) can
  match): glTF has no packed normal or byte-mask attribute types, so the octahedral normal
  and masks are application attributes `_NORMAL_OCT` and `_MASKS`; there is no `NORMAL`.
  `DecodedModel.lods` (all levels in one file, sharing the vertex arrays) is kept as one
  index accessor per level plus `meshes[0].extras.arcward.lods`; the primitive draws level
  0 so ordinary viewers show the finest mesh. `encodeModelGlb` takes an optional
  `{ lods }` third argument for that; the spec's two-argument call still works.
- Mask conventions: ambient occlusion 255 = fully open (glTF occlusion convention), edge
  wear 255 = fully worn. Open edges do not wear.

## Validator run

Khronos glTF-Validator 2.0.0-dev.3.10 (npm `gltf-validator`, installed in a scratch folder
outside the repo, not a dependency), on files written from the test meshes:

| File | Errors | Warnings | Infos |
| --- | --- | --- | --- |
| cube (24 vertices, uint16) | 0 | 0 | 1 |
| sphere (561 vertices) | 0 | 0 | 1 |
| sphere with 3 levels of detail | 0 | 0 | 3 |
| sphere 256 x 300 (77,357 vertices, uint32) | 0 | 0 | 1 |

The infos are `UNUSED_OBJECT`: `TEXCOORD_0` (no material samples it) and, with levels of
detail, the index accessors for levels 1 and 2. Both are expected.

## Timing

Node 22 in the cloud container (4 cores), a 39,600-triangle sphere (20,301 vertices,
725,896 bytes), warm: `bakeMasks` 48 ms, `encodeModelGlb` 5.5 ms, `decodeModelGlb` 2.3 ms
(cold first run 73 / 19 / 12 ms). Offline tool code; no budget in the task.

## After the contract merged (05:30 UTC)

- `contract-models` (PR 1089) merged: the local mirror is gone, imports come from
  `@arcward/core` (identical types). The package tsconfig now keeps the base `lib` and
  adds `@webgpu/types`, because core's barrel names DOM and WebGPU types.
- Planning accepted two conventions on #114. The tool follows both: glTF axes kept as they
  are (`2026-12-09-model-placement-and-lod`: +y up, nose +z, octahedral normals with +z as
  the pole, no flip), and material ids are slots 0..7 (`2026-12-09-model-material-slots`);
  `encodeModelGlb` now refuses any other id, with the vertex in the message.
