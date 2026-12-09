---
id: tools-model-glb
title: "Model tool: write and read the runtime .glb subset"
milestone: M2
wave: 14
package: tools/models
owns:
  - tools/models/package.json
  - tools/models/tsconfig.json
  - tools/models/AGENTS.md
  - tools/models/src/glb/**
  - tools/models/src/index.ts   # glb exports only
depends_on: [contract-models]
critical_path: false
size: S
design: [04-rendering.md, 34-rendering-pipeline.md, 08-performance-and-observability.md]
---

## Goal

Turn a `SourceMesh` into the bytes the game loads, and back, exactly as `MODEL_VERTEX_LAYOUT` says.

## Consumes

`SourceMesh`, `DecodedModel`, `MODEL_VERTEX_LAYOUT` from `@arcward/core`.

## Produces

- `encodeModelGlb(mesh: SourceMesh, masks: Uint8Array): Uint8Array`: quantises to the layout (octahedral normals, unorm16 uvs), one buffer, one triangle list, valid glTF 2.0 binary with no colour and no textures.
- `decodeModelGlb(bytes): DecodedModel` for tests and the check command; rejects anything outside the subset with a clear error.
- `bakeMasks(mesh): Uint8Array`: ambient occlusion from vertex neighbourhood and edge wear from dihedral angle, deterministic.

## Steps

1. Tests first with meshes built in the test (cube, sphere): round trip within quantisation error, byte-identical on a second run, malformed input rejected.
2. Implement and export.

## Definition of done

- Output opens in a standard glTF validator with no errors (validator run recorded in the log, not a dependency).
- No new runtime dependency anywhere.

## Out of scope

LODs, the command line, the manifest (their own tasks).
