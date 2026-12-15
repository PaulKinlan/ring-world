# 2026-12-15 — Smooth Procedural Geometry Round 6: `sidekick/model.ts` (#6673)

- Issue: #6673 (`Refs #5374, #5375`)
- Branch: `antigravity/feat-smooth-sidekick-sk4`

## Summary

- Audited `packages/render/src/{craft,avatars,space-tethers,craft-sonic-cone,world-markings}` (`craft` uses 2D perimeter SDF strips + external GLBs; `avatars` uses GLB + SDF billboards; `space-tethers` uses 2D ribbon + SDF quads; `craft-sonic-cone` uses 36-seg analytic cones; `world-markings` uses terrain decals) and upgraded **`packages/render/src/sidekick/model.ts`** (`561 <= 600` LOC) — the #1 remaining raw flat-faceted player-facing 3D procedural builder (`Sk4MeshBuilder.addTriOutward` previously pushed 3 unshared vertices per triangle at `v/t = 3.000`).
- Rebuilt all 3 SK4 Survey Drone sub-models (`[chassis, skids, gimbal]`, 3 LODs each) using shared crease-welded `SmoothMeshBuilder` & `sampleBezierProfile` (`../artifacts/lathe.ts`):
  - **Chassis (`sub=0`)**: Bezier-lathed aerodynamic underbelly & domed upper sensor carapace (`aspectZ = 1.22`, crisp equatorial chine), monotonic forward `+Z` optic bezel & convex domed sapphire eye lens, chamfered swept dorsal spine fin + shroud pylons, and beveled tapered split-crescent thruster shrouds (`verts=1421, tris=1734, v/t=0.819, lodTris=784/548/402, minDot=0.8386`).
  - **Skids (`sub=1`)**: Chamfered circular struts + continuous swept landing ski blades with upturned accent toe tips (`verts=744, tris=984, v/t=0.756, lodTris=384/336/264, minDot=0.7909`).
  - **Gimbal (`sub=2`)**: Bezier-lathed flared thruster nozzle cone + metal gimbal collar (`verts=272, tris=362, v/t=0.751, lodTris=204/104/54, minDot=0.8683`).
- Preserved exact `DecodedModel` vertex/index layout (`octEncode` Int16 normals, `Uint16Array` indices, `SK4_MODEL_ROLES`, `SK4_CONCEPT_SKETCH`, zero extra draw calls, `-41%` fewer vertices across higher-resolution LODs).
- Updated `packages/render/src/sidekick/sidekick.test.ts` to decode octahedral normals across all 3 corners of every triangle (`dot > 0.5`), enforce `v/t < 1.2`, and verify descending LOD triangle counts (`lod2 <= lod1 <= lod0`).

## Checks

- Fixed flat-step axial normal hint (`dr > 0 ? -1 : 1`) in `Sk4MeshBuilder.addLathe` and added explicit overhang-step orientation assertions (`y = -0.1 -> -Y` on gimbal collar underside, `z = 0.258 -> +Z` on lens bezel step) in `packages/render/src/sidekick/sidekick.test.ts`.
- `pnpm --filter @arcward/render exec vitest run --project node src/sidekick/sidekick.test.ts src/sidekick/wiring.test.ts`: passed (`2/2` files, `10/10` tests).
- Pending Stage-1 off-GPU `pnpm check --strict --browser=none` and Stage-2 Chromium `[chromium-slot]` verification.
