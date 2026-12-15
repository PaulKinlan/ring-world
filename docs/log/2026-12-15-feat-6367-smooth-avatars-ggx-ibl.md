# 2026-12-15 feat(#6367): smooth avatars, extended LOD0, Smith-GGX + sky IBL

## Summary
- Extended `AVATAR_LOD_MAX_DISTANCES_M` from `[35, 75, 120]` to `[60, 95, 120]` in `packages/render/src/avatars/suit-partition.ts` so full-detail LOD0 avatars remain crisp across medium range.
- Added continuous `smoothstep` joint-pivot blend weights in `poseExplorerVertex` (`packages/render/src/avatars/explorer-suit.wgsl`) across waist (`y=0.95`), elbows (`y=1.15`), and knees (`y=0.51`) to eliminate rigid bone-seam creases without extra vertex attributes or extra bind groups.
- Upgraded `fsSuit` (`packages/render/src/avatars/explorer-suit.wgsl`) to Schlick `V·H` Fresnel + height-correlated Smith-GGX visibility + `reflect(-V, N)` sky-horizon analytical IBL, coupling direct sun, indirect hemisphere, reflection, and human rim lighting cleanly to `sunVis` / `sunColor` (no artificial night daylight floor, zero `pow()`, zero `dpdx/dpdy/fwidth`).
- Updated and expanded unit & WGSL checks in `packages/render/src/avatars/pass.test.ts`.

## Verification
- `pnpm --filter @arcward/render exec vitest run --project node src/avatars/pass.test.ts`: 10/10 passed.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/avatars/pass.browser.test.ts`: 3/3 passed (`408 ms` test duration, Metal 3 `f16=true`, `1440p high`):
  - `explorers3d=16`: `p50=0.1016 ms`, `p95=0.1130 ms`
  - `instances=128`: `p50=0.5164 ms`, `p95=0.5234 ms`
- `env -u CI pnpm --filter @arcward/tool-bench test:browser`: 17/17 passed (`apple · metal-3`, `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `2.16%`, `ref-into-the-ground` `1.41%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `1.57%`).
- Stage 2 strict full-check (`pnpm check --strict`): run on final head.
