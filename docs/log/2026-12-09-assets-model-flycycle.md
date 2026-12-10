# 2026-12-09 assets-model-flycycle (Claude Code, Opus 5.5)

Task: `docs/tasks/assets-model-flycycle.md`, issue #1105, PR #1126.

## What I did
- Drew three rough silhouettes (Lancer, Courier, Outrigger) and asked Paul to pick:
  `docs/questions/2026-12-09-flycycle-silhouette.md`. Built the recommended one, **Lancer**,
  while the card is open.
- `tools/models/generate/flycycle.ts`: `buildFlycycle(): SourceMesh`, built from lofts of
  superellipse sections (hull, seat, spine strip), surfaces of revolution (thruster pods,
  lamps), swept tubes (skids, struts, handlebar, grips), a thin raked windscreen shell, pod
  fins and aerofoil pylons. All helpers stay in the file, as the task asks.
- Frame: metres, +y up, origin at the base centre (bottom of the skids), **nose points +z**
  (so +x is the rider's left). The contract does not name a forward axis; +z follows glTF.
- Materials use the shared slot ids of the proposed decision
  `2026-12-09-model-material-slots` (PR 1128, render-model-weathering), so the model takes
  the culture palette like every other model: hull = 0 primary, underside = 1 secondary,
  spine stripe and fins = 2 accent, skids/struts/bar/collars/nozzle cones = 3 metal,
  intakes/pylons/footboards/seat/grips = 4 trim, windscreen and lamps = 7 glass.
  `FLYCYCLE_MATERIALS` is the slot name list; `FLYCYCLE_MATERIAL` maps each part to its slot.
  The task named a "thruster" material, but the slots have no emissive role: the nozzle cones
  are metal and any glow is the renderer's job (noted on the PR).
- Every solid is closed and wound outward; hard edges come from separate smooth patches
  (normals are welded by position within a patch only), so material seams and panel grooves
  read crisp while curved surfaces stay smooth. Each triangle has a single material.
- `FLYCYCLE_SIZE` is exported: 3.0 x 1.6 x 1.12 m, seat top 0.67 m. The sim names no hull
  size, only the rider's eye 1.35 m above the craft base (`eyeOffsetM` in
  `packages/sim/src/craft/tuning.ts`); seat top plus a forward-leaning seated eye (0.68 m)
  matches it, and a test holds that.

## Measured
- 13,892 triangles (craft LOD 0 ceiling 15,000), 8,483 vertices, 6 materials.
- Bounds 3.000 x 1.594 x 1.101 m (length x width x height).
- Deterministic: SHA-256 of all arrays `3645d7f0…5261` in two separate processes; the test
  compares two builds in one run.
- `node --test tools/models/generate/flycycle.test.ts`: 8 pass (array shapes, LOD 0 ceiling,
  materials, unit normals and 0..1 uvs, no degenerate triangles, closed and outward wound,
  size within 5%, same bytes). Typecheck and biome clean on both files.

## Renders
Quick raw-WebGPU preview (SwiftShader in headless Chromium, 4x MSAA, one sun plus sky
light; preview colours only, the model stores none). The harness is in
`2026-12-09-assets-model-flycycle/preview/` (`index.html`, plus the dump and screenshot
scripts as `.txt`). Views: `hero.jpg`, `rear34.jpg`, `side.jpg`, `top.jpg`, `front.jpg`,
`back.jpg`, and `four-sides.jpg` with all six.

## Left open
- The `tools/models` package (package.json, tsconfig) belongs to `tools-model-glb` (#1097)
  and does not exist yet, so CI cannot run these tests until it lands. Locally I ran them
  with an untracked `tools/models/node_modules/@arcward/core` link.
- Stacked on the contract PR #1089; merge `main` back in once that lands.
- No lower LODs here: `tools-model-lod` makes them.

## Conventions accepted on #114 (05:27 UTC)
- Material slots 0..7 (`2026-12-09-model-material-slots`, PR 1128): followed, see above.
- Axes, yaw and LOD (`2026-12-09-model-placement-and-lod`, PR 1125): the model is right-handed,
  +y up, nose +z, +x to the rider's left, counter-clockwise front faces, origin at the base
  centre, so at yaw 0 its nose points along +s and nothing is flipped on import. LOD by
  screen size is chosen by the renderer; the generator only supplies level 0.

## Per-model material names (Paul, 12:14 UTC; planning thread 12:17 UTC)
`2026-12-09-per-model-material-names` supersedes the fixed slots. The generator now has
`buildFlycycleModel(): { mesh, materials }` (`buildFlycycle()` still returns the mesh). Its
ids are compact and named with base names: 0 primary, 1 secondary, 2 accent, 3 metal,
4 trim, 5 glass (glass moved from 7 to 5; looks are unchanged because the renderer maps by
name). The test checks every used id is named and every name used, and checks names with a
`isModelMaterialName` from `@arcward/core` (the local mirror was swapped for the import after PR 2321 merged).
