---
id: tools-model-import-cli
title: "Model tool: pnpm models import and check, manifest, CI hook"
milestone: M2
wave: 15
package: tools/models
owns:
  - tools/models/src/cli.ts
  - tools/models/src/manifest.ts
  - tools/models/src/manifest.test.ts
  - tools/models/src/index.ts   # cli and manifest exports
  - assets/models/README.md
  - assets/models/manifest.json
  - package.json   # the `models` script line only
  - tools/check/src/models.ts
  - tools/check/src/cli.ts   # one line calling checkModels
depends_on: [tools-model-glb, tools-model-lod]
critical_path: false
size: S
design: [04-rendering.md, 34-rendering-pipeline.md, 08-performance-and-observability.md]
---

## Goal

One command puts a model into `assets/models/`, and CI refuses anything over budget or without a recorded source.

## Consumes

`encodeModelGlb`, `bakeMasks`, `buildLods`; `ModelManifest`, `MODEL_LIMITS` from `@arcward/core`; AGENTS.md rule 5.

## Produces

- `pnpm models import <generator.ts | source.glb> --id --kind --licence`: writes `assets/models/<id>/lod{0,1,2}.glb` and `SOURCE.md` (source, licence, exact command).
- `pnpm models check`: rebuilds `manifest.json` from the folders; fails on a difference, a file over `MODEL_LIMITS`, or a missing `SOURCE.md`. Called from `tools/check`.
- `assets/models/README.md`: the rules in ten lines.

## Steps

1. Tests first on a temporary folder.
2. Implement, wire the script and the check.

## Definition of done

- A model over a limit is refused with the number and the limit in the message.
- `pnpm check` passes with an empty `assets/models/`.

## Out of scope

Reading authored Blender or scanned files with textures (later, through the same gate).
