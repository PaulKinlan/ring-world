---
id: ridge-skyline
title: "Frame a split condenser tower from the ridge down to the water house"
milestone: M4
wave: 53
package: packages/render
owns:
  - packages/render/src/hero-landmarks/ridge*
  - packages/render/workbench/ridge*
depends_on: [building-regional-kit]
critical_path: true
size: M
design: [04-rendering.md]
---

## Goal

Give players one recognisable landmark at 1 km, roof steps and a channel at 200 m, and a readable doorway at 5 m. Leave broad areas of wilderness between sites.

## Consumes

Use the building recipes, hero-landmarks/placement.ts, meshes.ts and packHeroLandmarksInto as references. Preserve the three existing archetypes, 64 visible limit, window exclusions and fade distances.

## Produces

A render-local ridge scene builder and deterministic approach workbench with three saved camera poses. Provide a bounded representation for later attachment to the selected fault site.

## Steps

1. Block out two tapered stone fins leaning apart with a clear sky slot and sparse alloy cross ties. Keep the slot through distant LOD. Set the tower away from the roofline and preserve the arch in negative space.
2. Test paired views on a level bench and side slope. Use actual terrain height and conservative bounds. Reject submerged, hidden or window-strip sites. Avoid random decorations on every ridge. Never move existing landmarks or change saved IDs.
3. Record the light-facing and backlit silhouettes, distance transitions and low-quality fallback. Keep the demonstration opt-in and separate from procedural global density.

## Definition of done

- [ ] From each recorded camera the tower stays grounded and remains legible without bloom or labels. No pop, z-fighting, frame spikes or visual interference with existing landmarks.
- [ ] Exercise occlusion, seam wrap, cylinder windows and missing terrain. Provide GPU timings and show the original pass is unchanged with the experiment disabled.
- [ ] Inspect the workbench on the preview. No default gameplay change. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No changes to existing lore indexing or global spawn density. The next integration owns gameplay placement.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.
