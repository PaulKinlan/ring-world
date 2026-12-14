# Log: Smooth Organic Geometry & Tessellation for Explorer Suit & Artifacts (#6179)

- **Issue:** #6179 (`enhancement`, `size-M`)
- **Branch:** `antigravity/feat-6179-smooth-explorer-artifact-geometry`
- **Tool / Model:** `antigravity hydrogen-l-tf-high`

## Baseline Audit -> Changes

1. **Explorer Suit (`tools/models/src/recipes/explorer-suit-parts.ts`, `assets/models/explorer/**`, `packages/render/src/avatars/suit-bytes.ts`):**
   - Upgraded Surface-Nets SDF grid resolutions (`helmet` `[22,22,22] -> [30,30,30]`, `collar` `[18,10,18] -> [26,18,26]`, `chest` `[22,24,18] -> [28,30,24]`, `pelvis` `[18,14,16] -> [24,18,20]`, `thrusters` `[16,14,14] -> [22,18,18]`, `armUpper`/`armFore` `[14,18,14] -> [20,24,20]`, `legThigh` `[16,20,16] -> [22,26,22]`, `legBoot` `[16,22,18] -> [22,28,24]`) and Taubin smoothing iterations (`5–7`).
   - Upgraded Catmull-Clark visor lattice (`5x3` `levels: 1` -> `7x4` `levels: 2`), pauldrons (`levels: 1 -> 2`), and backpack (`levels: 2 -> 3`).
   - Raised smooth crease thresholds (`32°–46° -> 56°–64°`) on curved suit anatomy while preserving intentional faceted beacon crystal (`24°`) and rebalanced QEM `lodTargets` cleanly within `MODEL_LIMITS.prop.maxTrianglesPerLod = [4000, 1000, 250]`.
   - **Measured result:** `1942 / 888 / 148` tris (`1421` verts, `38.9 KB` Meshopt GLB) -> **`3149 / 874 / 183`** tris (`1745` verts, `49.3 KiB` / `50,444 B` Meshopt GLB, built in `134 ms`). Republished `explorer-suit.5fbb4309.glb`, `README.md`, `SOURCE.md`, `assets/models/manifest.json`, and `packages/render/src/avatars/suit-bytes.ts`.

2. **Physical Artifacts (`packages/render/src/artifacts/types.ts` `buildArtifactMesh`):**
   - Increased Bezier lathe resolution for bottle hulls / relic plinths / waist rings / collars from `20` to `36` radial sides (`steps` `2..4 -> 4..6`), chime rods / crown spires from `12` to `24` radial sides (`steps: 2 -> 4`), and raised `SmoothMeshBuilder` crease threshold `52° -> 58°` (preserving hard `creaseEnd` steps & caps).
   - **Measured result:** `2834` welded vertices (`<< 65,535` Uint16 cap), `15624` indices (`5208` triangles).

3. **Shared Wayfinder Cairn Artifact (`tools/models/generate/shared-wayfinder-cairn.ts`, `assets/models/prop/shared-wayfinder-cairn/**`):**
   - Replaced flat-only normal path in `emitClosedSolid` with crease-angle smooth welding (`36°–55°`) so curved stone slabs, `14`-side bronze survey rods/ferrules, `20`-side glass lantern drum/dome & weather canopy, `18`-side pedestal & zenith cone, and `28x10` / `24x10` bronze binding tori shade smoothly while flat end-caps and `+z` box tablets remain crisp.
   - **Measured result:** `1748 / 1000 / 250` -> **`2840 / 1000 / 250`** tris (`8520` verts, `230,416 B` GLB, `0` open/non-manifold/degenerate edges, `sha256=9094c50f036b`). Republished `shared-wayfinder-cairn.1f3b1f80.glb` and verified `pnpm models check` (`151 models passed`).

4. **Sculpt Studio & Workbench Procedural Recipes (`tools/models/src/sculpt/studio-cli.ts`, `apps/web/src/workbench/sculpt/procedural-recipes.ts`):**
   - Raised default `subdivideLevel` (`1 -> 2`, clamped `[0, 3]`) and smooth default crease (`38° -> 52°`) in `studio-cli.ts`, and upgraded radial/lathe/ellipsoid tessellation plus chamfered dorsal pack in `procedural-recipes.ts` (`explorer-suit` `28`-seg torso / `18`-seg boots, `36`-seg `lathe-artifact`, denser `organic-pod`).

## Verification

- `pnpm models check`: passed (`151 models`).
- Targeted unit suites (`explorer-suit.test.ts`, `studio-cli.test.ts`, `m4-m6-cairn-mirror-array.test.ts`, `manifest.test.ts`, `artifacts/pass.test.ts`, `avatars/pass.test.ts`, `workbench/sculpt/sculpt.test.ts`): passed.
- Stage 1 strict off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): executed on branch head (`0` Chromium launched).
