# Log: Smooth Organic Geometry & Tessellation for Explorer Suit & Artifacts (#6179)

- **Issue:** #6179 (`enhancement`, `size-M`)
- **Branch:** `antigravity/feat-6179-smooth-explorer-artifact-geometry`
- **Tool / Model:** `antigravity hydrogen-l-tf-high`

## Goals & Baseline Audit

- `tools/models/src/recipes/explorer-suit-parts.ts` -> `assets/models/explorer/explorer-suit.e6a6365e.glb` (`1942 / 888 / 148` tris, `1421` verts, `38.9 KB` Meshopt GLB vs `MODEL_LIMITS.prop.maxTrianglesPerLod = [4000, 1000, 250]`). Coarse Surface-Nets grids (`14–22`), `levels: 1` Catmull-Clark visor/pauldrons, tight `creaseDeg` (`32°–46°`), and low LOD0 QEM targets caused visible faceting.
- `packages/render/src/artifacts/types.ts` (`buildArtifactMesh`): `20`-side body/collar/waist and `12`-side chime tubes / crown spires.
- `tools/models/generate/shared-wayfinder-cairn.ts` -> `assets/models/prop/shared-wayfinder-cairn/`: `8`-side flat-shaded rods/glass/canopy/slabs (`1748 / 1000 / 250` tris).
- `tools/models/src/sculpt/studio-cli.ts` & `apps/web/src/workbench/sculpt/procedural-recipes.ts`: low default subdivision levels (`1`) and low radial segment counts (`10` boots, `18` torso, `20` lathe-artifact).

## Changes & Verification

- In progress on `antigravity/feat-6179-smooth-explorer-artifact-geometry`.
