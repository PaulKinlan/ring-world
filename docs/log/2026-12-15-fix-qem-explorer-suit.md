# 2026-12-15 fix-6578: reuse QEM adjacency nodes, refresh normals & re-bake smooth symmetric explorer-suit

Who: [antigravity render-taa]. Issue #6578 (Refs #5374). Upgrade #1 from the 2026-12-15 mesh-smoothness audit.

## Root Cause

`tools/models/src/sculpt/qem.ts` (`simplifyQemFast`) allocated `const maxNodes = triCount * 3` (line 89), which initial setup (lines 134–141) filled to `nodeLen === maxNodes` before any edge collapse ran. Line 461 (`if (nodeLen < maxNodes) linkTriVert(keep, ti)`) was therefore always `false`. Surviving triangles incident to `drop` were never spliced into `keep`, so subsequent collapses bypassed the fold-over guard and skipped `liveTris--`, collapsing far past `target` before silently discarding degenerate triangles at output.

On `explorer/explorer-suit` (`38,808` raw sculpted triangles across 18 parts and 12 bones), this crushed LOD0 down to `3,149` tris (with `pelvis` at `130`, `chest` at `287`, forearms at `104 / 106`, and `54`-tri L/R thigh asymmetry at `222 / 168`). `explorer-suit.ts` also kept pre-QEM vertex normals after decimation.

## Changes

- `tools/models/src/sculpt/qem.ts`:
  - Skips index-degenerate input triangles during setup so `liveTris` matches emitted triangles exactly.
  - Splices `drop`'s surviving incident nodes directly into `vHead[keep]` in-place (reusing the existing `triCount * 3` pool with zero extra allocations) and clears `vHead[drop] = -1`.
  - Refreshes `triNorm` on surviving rewritten triangles so subsequent fold checks evaluate against current face normals, guards against zero-area input normals in the dot check, and bumps `maxRequeues` to `edgeLen * 8`.
- `tools/models/src/recipes/explorer-suit-parts.ts`: tuned symmetric `lodTargets` to fit inside `MODEL_LIMITS.prop` (`[4000, 1000, 250]`, zero `packages/core` change).
- `tools/models/src/recipes/explorer-suit.ts`:
  - Added `recomputeAngleWeightedNormals` to refresh each part's vertex normals from its decimated LOD0 topology while preserving pre-QEM crease splits and the single shared LOD0/1/2 vertex buffer.
  - Mirrored paired `-r` limb parts (`pauldron-r`, `arm-upper-r`, `arm-fore-r`, `leg-thigh-r`, `leg-boot-r`) across X from their already-simplified `-l` counterparts (flipping `x`, `nx`, and triangle winding) for exact L/R symmetry across all 3 LODs.
- Re-baked `assets/models/explorer/explorer-suit.52edb44e.glb` (replacing `explorer-suit.cebcaf65.glb`, preserving `EXT_meshopt_compression`), `SOURCE.md`, `README.md`, `assets/models/manifest.json`, and `packages/render/src/avatars/suit-bytes.ts`. All 4 relief texture files and `prompt.json` are byte-identical and untouched.
  - Exact re-bake command: `node tools/models/src/recipes/explorer-suit.ts --out assets/models/explorer --write-bytes packages/render/src/avatars/suit-bytes.ts && pnpm exec biome check --write packages/render/src/avatars/suit-bytes.ts`
  - Determinism check: re-running into a clean copy produces byte-for-byte identical `explorer-suit.52edb44e.glb` (SHA-256 `52edb44efc9e47998c7dd9ec71a202bad70a7a9c26cb742c16c86d359d5dd0b8`), `SOURCE.md`, `README.md`, and `suit-bytes.ts` payload.
- `packages/render/src/avatars/suit-partition.ts`: updated the stale `0..35 / 35..75 / 75..120 m` comment to `0..60 / 60..95 / 95..120 m` matching `AVATAR_LOD_MAX_DISTANCES_M`.
- Tests: added `tools/models/src/sculpt/qem.test.ts` (target accuracy without overshoot, fold-free winding with degenerate input triangle, mirrored symmetry) and extended `tools/models/src/recipes/explorer-suit.test.ts` (`>= 3800` LOD0 tris, strict L/R bone symmetry across all 3 LODs, unit normals).

## Measurements (`explorer/explorer-suit`)

| Metric | Before (`cebcaf65`) | After (`52edb44e`) | Delta |
| --- | ---: | ---: | ---: |
| LOD0 / LOD1 / LOD2 tris | 3,149 / 874 / 183 | 3,987 / 988 / 246 | +838 / +114 / +63 |
| Vertices (`v/t` LOD0) | 1,745 (0.55) | 2,185 (0.55) | +440 |
| Raw GLB size | 66.9 KB | 83.2 KB (85,188 B) | +16.3 KB |
| Meshopt GLB bytes | 50,444 B (49.3 KB) | 57,572 B (56.2 KB) | +7,128 B |
| Flat-shaded LOD0 tris | 10 (0.32%) | 8 (0.20%) | -2 |
| Max L/R bone asymmetry (LOD0) | 54 tris (thighs 222 vs 168) | 0 tris | -54 |
| `boundsM.min.x / max.x` | -0.3167 / +0.3219 | -0.3217 / +0.3217 (exact mirror) | 0 |
| Min signed bone volume (LOD0) | — | +1.90e-3 (all 12 outward CCW) | — |

Per-bone LOD0 triangles (`0..11`):
- Before: `130, 287, 737, 329, 266, 104, 294, 106, 222, 250, 168, 256`
- After:  `260, 520, 990, 371, 320, 180, 320, 180, 220, 203, 220, 203`

## Checks

- `pnpm models check`: passed (151 models).
- Stage 1 (no Chromium, `cd165a254` on `origin/main@07bdb83a8`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — passed in `74 s` (recorded on PR #6581).
- Stage 2 (merged `origin/main@75a192c0c`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` and `env -u CI pnpm --filter @arcward/tool-bench test:browser` — recorded on PR #6581.
