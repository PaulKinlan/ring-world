---
id: assets-craft-models
title: "First models through the pipeline: flycycle and personal ship"
milestone: M2
wave: 15
package: assets/models
owns:
  - assets/models/flycycle/**
  - assets/models/personal-ship/**
  - tools/models/generate/**
depends_on: [tools-model-import, render-models]
critical_path: false
size: M
design: [13-fast-travel.md, 21-player-movement-and-camera.md, 33-visual-target.md]
---

## Goal

Prove the pipeline end to end with the two craft Paul chose (decision `2026-12-08-flying-craft-in-m2`): real models for the flycycle and the personal ship, replacing generated placeholder shapes.

## Consumes

`pnpm models import` and `pnpm models check` (`tools-model-import`). The craft sizes and seat positions used by `sim-flycycle-and-boost` and `render-craft`. `MODEL_LIMITS.craft`.

## Produces

- `tools/models/generate/flycycle.ts` and `personal-ship.ts`: scripts that build each source mesh from code (hull sections, fairings, thruster housings, seat), with material ids and edge-wear masks, and write a source `.glb`. Deterministic: same script, same bytes.
- `assets/models/flycycle/` and `assets/models/personal-ship/`: the three LODs and `SOURCE.md` naming the script as the source and `own` as the licence.
- Both models in `assets/models/manifest.json`.

## Steps

1. Agree silhouettes first: three rough shapes of each as workbench screenshots in the PR, as a question file in `docs/questions/` for Paul to pick from.
2. Write the generator scripts, import, and check.
3. Hand `render-craft` the model ids (a note on its issue), so it can swap its placeholder for the models behind `?flags=craft,models`.

## Definition of done

- `pnpm models check` passes with both models inside `MODEL_LIMITS.craft`.
- Screenshots of both models in the models workbench under two star classes in the PR.
- No file in `assets/models/` without its source.

## Out of scope

Models made in Blender or by an image-to-3D service (allowed later through the same import gate, with their source recorded). Ruins and stations. Changing `render-craft` or the sim.
