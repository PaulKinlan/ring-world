---
id: building-regional-kit
title: "Build three distinct architectural families from reusable structural bays"
milestone: M4
wave: 52
package: packages/render
owns:
  - packages/render/src/building/architecture/**
  - packages/render/workbench/hamlet*
depends_on: [building-hamlet-fixture]
critical_path: true
size: M
design: [10-digging-and-building.md]
---

## Goal

Turn the approved water house layout into reusable visual recipes. A player should recognise the purpose of a settlement from its silhouette before seeing surface texture.

## Consumes

Use the assembled fixture, BuildingRenderItem, src/building/meshes.ts, building.wgsl and batch.ts. Preserve all five persisted IDs and the 64-byte instance format.

## Produces

An internal buildSiteParts(seed, family, state, footprint) recipe producing bounded structures, attachment locations and entrance clearance. Keep generated scenery distinct from player edits.

## Steps

1. Test each family as an unlit silhouette. Water house steps into the hillside under deep slate eaves. Ridge relay stands on paired braced legs with an open wind slot. Flood court wraps a basin with a raised arcade and a dry crossing.
2. Share bay dimensions, buttresses, roof joints and thresholds. Derive seeded variation from local coordinates. Intact, abandoned and repaired versions must differ structurally with the main walkable opening unchanged. Keep footprints stable as detail fades.
3. Batch via existing instancing. Validate winding, material direction and contact on slopes. Coordinate with #6463 so cosmetic scenery never acquires player ownership. If extending the ABI becomes necessary, isolate that prerequisite.

## Definition of done

- [ ] Test three families × three states × three slopes. No disconnected load-bearing pieces, intersecting entrances or part count overflow. Stress near the 2048 instance cap.
- [ ] Show silhouettes at 200 m, approaches at 20 m and threshold details at 2 m. Confirm differences survive greyscale, low quality and reduced motion. Report triangles, draw calls and frame cost against the fixture.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No serialized player part changes, global placement, new renderer dependency or unrelated asset conversion (#6479).

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.
