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
- Stage-1 off-GPU (`732faf176`): `pnpm check passed on 732faf176 in 52 s` (`repo checks` `24/24` in `6.4 s`, `7/7` workspace tasks incl. `@arcward/render`, `@arcward/web:test:node` `474/474` / `2897/2897`, `bundle-budget: passed`).
- Stage-2 Chromium (`d51883851`, merged `origin/main@434630b88`):
  - `pnpm check passed on d51883851 in 42 s` (`repo checks` `24/24` in `5.1 s`, `7/7` tasks, `bundle-budget: passed`, targeted `@arcward/render` browser `2/2` files / `11/11` tests in `1.19 s` — `src/sidekick/pass.browser.test.ts` `2/2` in `141ms`, `[sidekick laptop-1080p 1920x1080 low] normalisedMs=0.630`, `[sidekick hero-1440p 2560x1440 high] normalisedMs=0.855`).
  - `pnpm --filter @arcward/tool-bench test:browser` (`apple · metal-3`): `17/17` passed in `21.11 s` (`ref-first-light`: `0.02%`, `ref-from-the-ridge`: `1.24%`, `ref-high-day`: `0.22%`, `ref-into-the-ground`: `0.07%`, `ref-into-the-star`: `0.17%`, `ref-long-dusk`: `0.04%`, `ref-under-the-plate`: `0.30%`).
  - Full `pnpm --filter @arcward/render test:browser`: `186 passed | 1 failed | 1 skipped (188)` / `577 passed | 1 skipped | 1 failed (579)` in `17.38 s` (`src/sidekick/pass.browser.test.ts` `2/2` in `154ms`, `src/sidekick-capture/sidekick-capture.browser.test.ts` `2/2` in `64ms`); sole parallel-load failure `src/resolve/reactive.browser.test.ts:475` (`delta 0.1260 < 0.1`) passed alone (`1/1` file / `2/2` tests in `92ms`, `delta=0.0421 ms`, 1 re-run on `d51883851`).
