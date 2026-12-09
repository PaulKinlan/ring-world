---
id: assets-model-personal-ship
title: "Personal ship model, built by script"
milestone: M2
wave: 14
package: tools/models
owns:
  - tools/models/generate/personal-ship.ts
  - tools/models/generate/personal-ship.test.ts
depends_on: [contract-models]
critical_path: false
size: M
design: [13-fast-travel.md, 21-player-movement-and-camera.md, 33-visual-target.md]
---

## Goal

A real model for the personal ship Paul chose (decision `2026-12-08-flying-craft-in-m2`): an enclosed atmospheric cruiser about 9 m long: hull, canopy, stub wings, rear thruster bell, landing skids. Built by code, so its source is in the repository.

## Consumes

`SourceMesh`, `MODEL_LIMITS.craft` from `@arcward/core`. The craft size and seat position in `docs/tasks/sim-flycycle-and-boost.md`.

## Produces

- `buildPersonalShip(): SourceMesh`: deterministic, with material ids for hull, trim, glass or seat, thruster and underside, inside the level-0 triangle ceiling.
- Small shared helpers stay inside this file (lofted sections, capped tubes); do not create a shared helper file, the ruin kit and the other craft have their own.

## Steps

1. Three rough silhouettes first, as images in a `docs/questions/` file for Paul to pick from; carry on with the one you recommend.
2. Tests: closed surface, no degenerate triangles, bounds match the sim's craft size within 5%, same bytes every run.
3. Build the mesh.

## Definition of done

- Images of the model from four sides in the PR (any quick render will do until the workbench exists).

## Out of scope

Importing into `assets/models/` (`assets-models-publish`). Interiors. Animation.
