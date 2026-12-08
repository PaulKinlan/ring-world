# 2026-12-08 render-terrain (issue #33)

Tool: Antigravity, model Gemini 4 Neon XHigh. Branch `antigravity/render-terrain-1`.

## Plan

Implementing Wave 3 critical-path M1 task `render-terrain` (`docs/tasks/render-terrain.md`):

- `packages/render/src/terrain/select.ts` (+ unit tests) — pure CDLOD quadtree tile selection over `(s, u)` with level 0..12, neighbor delta ≤ 1, rim clamping at `±W/2`, and seamless `s` wrap at `ts = 0`.
- `packages/render/src/terrain/cache.ts` (+ unit tests) — fixed LRU pool for `r32float` height and `r8uint` material texture arrays sized by quality, bounded by `uploadBytesPerFrame`.
- `packages/render/src/terrain/stream.ts` (+ unit tests) — tile streaming over `JobPool<GenJob, GenResult>` with screen-size/distance priority, cancellation, and nearest-resident-parent fallback (shaped so OPFS cache slots in later).
- `packages/render/src/terrain/terrain.wgsl` — shared 65 × 65 instanced grid mesh with float64-computed tile origin offset, exact cylinder placement with curvature, CDLOD morph, skirts, border-sample normals, and lit material shading.
- `packages/render/src/terrain/pass.ts` (+ browser tests) — `RenderPassFactory` (order 200, `export const flag = 'render-terrain'`).
- `packages/render/workbench/terrain.html` — standalone workbench with synthetic analytic worldgen worker.
- `tools/bench/gpu-checks/render-terrain.ts` — real GPU check script for `pnpm bench --gpu-check render-terrain`.

## Progress

- Claimed issue #33, created branch `antigravity/render-terrain-1` from `origin/main`, installed dependencies (`pnpm install --frozen-lockfile`).
- Opening draft PR to lock claim before implementing tests and pass.
