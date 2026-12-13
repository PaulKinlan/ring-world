# 2026-12-13 — `feat(render/terrain)`: C¹ Smooth Height-Tile Normals & Curvature-Biased CDLOD (`#5857`, Wave 43-C)

- **Issue:** `#5857`
- **Agent / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/feat-5857-terrain-smooth-normals-cdlod` (cut from `origin/main` `72f81bc7e`)
- **Design / Decision:** `docs/decisions/2026-12-13-waves-43-45-bench-logic-and-organic-geometry.md`, `docs/design/74-logic-bench-runner-and-organic-geometry.md`

## Summary

Eliminated mid-distance C⁰ terrain slope Mach bands and horizon ridge faceting across `packages/render/src/terrain/` without changing existing `/w/` worldgen coordinates, vertex layouts, or `select-kernel.wasm`:

1. **Fast 4-Tap GPU Cubic B-Spline C¹/C² Slope Filtering (`packages/render/src/terrain/terrain.wgsl`):**
   - Added `sampleSlopeSmoothC1(uv, layer, distM, shoreWater)` using GPU Gems 2 positive-weight hardware bilinear decomposition (`4` `rg16float` `textureSampleLevel` fetches on `slopeTex` inside `[18 m .. 6,800 m]` dry land).
   - Pins smoothly to exact hardware bilinear along the outermost 1-texel border (`edgePin`), guaranteeing `0.0` seam error across tile borders and CDLOD parent morph transitions while smoothing interior C⁰ ridge/dune facets in `fs`, `fsM1`, and `fsSurfacesFar`.
   - Leaves `slopeTex` strictly fragment-only and avoids adding any registers or latency to `< 225 m` `prepass.wgsl`.

2. **Baked Geometric Curvature Metric & Zero-Alloc Curvature-Biased CDLOD (`curvature-cdlod.ts`, `cache.ts`, `select.ts`, `pass.ts`):**
   - `computeTileGeometricCurvatureM(heights, minH, maxH)` (590 LOC module) computes max coarse-vs-fine triangle height deviation (m) once per uploaded tile inside `TileLayerPool.allocate` (`cache.ts`, `1,812 <= 1,814` LOC), cached in a `KNOWN_BOUNDS_CAPACITY = 4096` ring buffer so evicted tiles remain remembered with zero extra GPU uploads.
   - `applyCurvatureBiasInto` (`select.ts`, `921 <= 922` LOC; `pass.ts`, `3,671 <= 3,883` LOC) runs zero-allocation post-selection refinement:
     - **Flat plains/oceans (`errM <= 0.14 m`, `errPx <= 0.28 px`):** merges 4 flat sibling leaves (`L -> L + 1`) when `minDist >= 1.72 * edge(L + 1)` and outer neighbors have no finer chain.
     - **Curved mountain ridges (`errM >= 1.1 m`, `errPx >= 0.72 px`):** refines top curved leaves (`L -> 4*(L - 1)`) within `cap`, preserving strict `|deltaLevel| <= 1`, s-wrap continuity, and `coarse.distanceM >= fine.morphEnd` / `maxCornerDist <= coarse.morphStart` (zero T-junctions).

## Checks

- `packages/render/src/terrain/curvature-cdlod.test.ts` (`5/5`), `select.test.ts` (`15/15`), `cache.test.ts` (`17/17`), `mesh.test.ts` (`4/4`), `pass-lifecycle.test.ts` (`24/24`), `materials.test.ts` (`6/6`): `71/71` tests pass.
- Off-GPU `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run on clean commit (recorded on Draft PR). Metal 3 Apple GPU verification (`macbook-coastal-high`, `macbook-great-bare-high`, `ref-from-the-ridge`) queued for `[chromium-slot]`.
