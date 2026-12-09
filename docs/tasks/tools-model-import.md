---
id: tools-model-import
title: "Model import gate: authored .glb in, checked runtime files and manifest out"
milestone: M2
wave: 14
package: tools/models
owns:
  - tools/models/**
  - assets/models/README.md
  - assets/models/manifest.json
depends_on: [contract-models]
critical_path: false
size: M
design: [04-rendering.md, 08-performance-and-observability.md, 33-visual-target.md]
---

## Goal

One command turns a source model into the files the game loads, and refuses anything over budget or with unclear rights. Nothing reaches `assets/models/` except through it.

## Consumes

`ModelManifest`, `ModelEntry`, `MODEL_LIMITS` and the vertex layout from `@arcward/core` (`contract-models`). AGENTS.md rule 5 (sources stay with assets).

## Produces

- `pnpm models import <source.glb> --id <id> --kind <kind> --source <url or script> --licence <CC0 | own>`: reads the source, drops colour textures and vertex colours, writes the mask word (material id, ambient occlusion, edge wear), builds LOD 1 and LOD 2 by simplification, quantises to the contract's vertex layout, and writes `assets/models/<id>/lod{0,1,2}.glb` plus `assets/models/<id>/SOURCE.md` (where it came from, licence, the exact command).
- `pnpm models check`: rebuilds `assets/models/manifest.json` from the folders and fails if it differs from the committed one, if any file is over `MODEL_LIMITS`, or if a `SOURCE.md` is missing. Wired into `tools/check` so CI runs it.
- `assets/models/README.md`: the rules in ten lines.
- Unit tests with small generated meshes (a cube, a sphere): limits enforced, colour removed, LODs get smaller, output is byte-for-byte the same on a second run.

## Steps

1. Tests first, with meshes built in the test (no binary fixtures).
2. Write the glb reader and writer for the subset used (one buffer, triangle lists, the contract's attributes). Simplification: use `meshoptimizer` if a release at least 24 days old installs from the registry; otherwise ship a plain edge-collapse and record that in the log.
3. Wire `pnpm models` and the `tools/check` hook.

## Definition of done

- A model over any limit is refused with the number and the limit in the message.
- Running the import twice gives identical bytes.
- `pnpm check` passes; the tool adds no dependency to any runtime package.

## Out of scope

Textures of any kind (masks live in vertices for this slice). Animation. Hosting large files on R2: every runtime file stays under 1 MiB and ships with the app for now.
