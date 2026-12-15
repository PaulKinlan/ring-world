---
id: building-hamlet-fixture
title: "Assemble a walkable hillside water house in the building workbench"
milestone: M4
wave: 51
package: packages/render
owns:
  - packages/render/workbench/building.ts
  - packages/render/workbench/building.html
  - packages/render/workbench/hamlet*
depends_on: []
critical_path: true
size: M
design: [10-digging-and-building.md]
---

## Goal

The Hamlet preset at /wb/render/building.html scatters loose pieces over a synthetic hillside. Keep the scatter stress test. Give artists one complete structure to judge from a first-person path. Start on the tuned ring near s=100 m, u=0 at long dusk and repeat at noon.

## Consumes

Read generateProceduralSettlementBatch and buildBuildingBatchFromItems in src/building/batch.ts, BUILDING_PART_KINDS and syntheticHeightAt. The distance control sets culling distance, not camera range.

## Produces

An assembled preset and deterministic buildHamletFixture returning BuildingRenderItem[] plus named doorway, approach and roof cameras.

## Steps

1. Write layout tests first. Survey the footprint at corners and threshold, choose a common floor datum and step the plinth into the grade. Use a recessed human-scale door, braced lintel, overlapping slate eaves and a channel running downhill. Place complete bays in local coordinates before applying one site rotation.
2. Keep the five existing part kinds. Expose preset and camera via URL, freeze orbit with play=0 and preserve the 1024-part stress option. Label the synthetic fixture as such.
3. Compare the old scatter and the new approach in identical light. Document any geometry impossible with current parts for the production kit.

## Definition of done

- [ ] Same input yields identical transforms. Test level, cross-slope and mirrored grade, including finite transforms, continuous supports, an open doorway sized to the actual player and no hovering roof corners.
- [ ] Capture three cameras at Low and High. A reviewer should identify the entrance at 20 m without UI. Record part count and draw calls. Validate clearance geometrically here, live collision in the encounter.
- [ ] Inspect the workbench on the preview. No default gameplay change. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No save changes, world generation, new inventory items or replacement of stress coverage.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.
