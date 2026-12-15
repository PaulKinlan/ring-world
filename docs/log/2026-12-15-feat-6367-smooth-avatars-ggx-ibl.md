# 2026-12-15 feat(#6367): smooth avatars, extended LOD0, Smith-GGX + sky IBL

## Summary
- Extended `AVATAR_LOD_MAX_DISTANCES_M` from `[35, 75, 120]` to `[60, 95, 120]` in `packages/render/src/avatars/suit-partition.ts` so full-detail LOD0 avatars remain crisp across medium range.
- Added continuous `smoothstep` joint-pivot blend weights in `poseExplorerVertex` (`packages/render/src/avatars/explorer-suit.wgsl`) across waist (`y=0.95`), elbows (`y=1.15`), and knees (`y=0.51`) to eliminate rigid bone-seam creases without extra vertex attributes or extra bind groups.
- Upgraded `fsSuit` (`packages/render/src/avatars/explorer-suit.wgsl`) to Schlick `V·H` Fresnel + height-correlated Smith-GGX visibility + `reflect(-V, N)` sky-horizon analytical IBL, coupling direct sun, indirect hemisphere, reflection, and human rim lighting cleanly to `sunVis` / `sunColor` (no artificial night daylight floor, zero `pow()`, zero `dpdx/dpdy/fwidth`).
- Updated and expanded unit & WGSL checks in `packages/render/src/avatars/pass.test.ts`.

## Verification
- Stage 1 (`biome`, `tsc --noEmit`, `vitest run --project node`, `pnpm check --strict --browser=none`) pending run.
- Stage 2 GPU / `tool-bench` paired BAAB (`<= +0.01 ms` Metal 3) & `pnpm check --strict` pending `[chromium-slot GRANTED]`.
