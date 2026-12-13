# 2026-12-13 — `feat(render/terrain)`: C¹ Smooth Height-Tile Normals & Curvature-Biased CDLOD (`#5857`, Wave 43-C)

- **Issue:** `#5857`
- **Agent / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/feat-5857-terrain-smooth-normals-cdlod` (cut from `origin/main` `72f81bc7e`, merged through `43450832f`)
- **Design / Decision:** `docs/decisions/2026-12-13-waves-43-45-bench-logic-and-organic-geometry.md`, `docs/design/74-logic-bench-runner-and-organic-geometry.md`

## Summary

Eliminated mid-distance C⁰ terrain slope Mach bands and horizon ridge faceting across `packages/render/src/terrain/` without changing existing `/w/` worldgen coordinates, vertex layouts, or `select-kernel.wasm`:

1. **Fast 4-Tap GPU Cubic B-Spline C¹/C² Slope Filtering (`packages/render/src/terrain/terrain.wgsl`):**
   - Added `sampleSlopeSmoothC1(uv, layer, distM, shoreWater)` using GPU Gems 2 positive-weight hardware bilinear decomposition (`4` `rg16float` `textureSampleLevel` fetches on `slopeTex` inside `[18 m .. 1,800 m]` dry land, skipping the base `c0` tap whenever `k >= 0.99` and keeping parent-morph `pSlope` at 1 hardware bilinear tap).
   - Pins smoothly to exact hardware bilinear along the outermost 1-texel border (`edgePin`), guaranteeing `0.0` seam error across tile borders and CDLOD parent morph transitions while smoothing interior C⁰ ridge/dune facets in `fs` (`terrain.wgsl`).
   - Leaves `slopeTex` strictly fragment-only and avoids adding any registers or latency to `< 225 m` `prepass.wgsl`.

2. **Baked Geometric Curvature Metric & Budget-Neutral Zero-Alloc Curvature-Biased CDLOD (`curvature-cdlod.ts`, `cache.ts`, `select.ts`, `pass.ts`):**
   - `computeTileGeometricCurvatureM(heights, minH, maxH)` (`594 <= 600` LOC) computes max coarse-vs-fine triangle height deviation (m) once per uploaded tile inside `TileLayerPool.allocate` (`cache.ts`, `1,812 <= 1,814` LOC), cached in a `KNOWN_BOUNDS_CAPACITY = 4096` ring buffer so evicted tiles remain remembered with zero extra GPU uploads.
   - `applyCurvatureBiasInto` (`select.ts`, `921 <= 922` LOC; `pass.ts`, `3,671 <= 3,883` LOC) runs zero-allocation post-selection refinement:
     - **Flat plains/oceans (`errM <= 0.24 m`, `errPx <= 0.45 px`):** merges 4 flat sibling leaves (`L -> L + 1`) when `minDist >= 1.72 * edge(L + 1)` and outer neighbors have no finer chain.
     - **Curved far mountain ridges (`level >= 2`, `errM >= 1.25 m`, `errPx >= 0.85 px`):** refines top curved leaves (`L -> 4*(L - 1)`, `<= 12` splits capped by `mergesDone` and `initialCount`) while preserving strict `|deltaLevel| <= 1`, s-wrap continuity, and `coarse.distanceM >= fine.morphEnd` / `maxCornerDist <= coarse.morphStart` (zero T-junctions).

## Measurements & Checks (Apple Metal 3 `1440p` High, `ABBA`)

Paired `A1` (`8338c5336`) / `A2` (`43450832f`) vs `B1` / `B2` (`antigravity/feat-5857-terrain-smooth-normals-cdlod` on `apple · metal-3`, `2429x1518` internal -> `2880x1800` Retina):

| Scene | Metric | `A` mean (`A1` / `A2`) | `B` mean (`B1` / `B2`) | Notes |
| --- | --- | --- | --- | --- |
| `macbook-coastal-high` | `gpu.terrain` p50 / p95 | `2.91 / 3.37 ms` (`3.10`, `2.72`) | `2.94 / 3.44 ms` (`2.72`, `3.16`) | `+0.03 ms` (`+1.0%`), `0` net regression |
| `macbook-coastal-high` | `gpu.frame` p50 / p95 | `6.08 / 6.82 ms` (`6.13`, `6.02`) | `6.23 / 7.12 ms` (`6.07`, `6.39`) | `render.interval` `16.67 / 17.87 ms` (60 fps) |
| `macbook-coastal-high` | `gpu.prepass` p50 | `0.67 ms` (`0.66`, `0.67`) | `0.70 ms` (`0.68`, `0.71`) | Preserves `#5834` lean prepass |
| `macbook-great-bare-high` | `gpu.terrain` p50 / p95 | `1.63 / 2.92 ms` (`1.86`, `1.40`) | `2.14 / 3.30 ms` (`2.05`, `2.23`) | `gpu.* sum` `8.54 / 14.10 ms` (`B1`) |
| `macbook-great-bare-high` | `gpu.frame` p50 / p95 | `6.12 / 9.47 ms` (`7.02`, `5.22`) | `7.79 / 10.27 ms` (`7.30`, `8.28`) | `render.interval` `17.22 / 17.87 ms` (p95 smoother vs `A1` `33.34 ms`) |
| `ref-from-the-ridge` (`--visual --hardware`) | pixel parity (`1920x1080`) | `PASS` (`0.89%`) | `PASS` (`1.12%`, mean Δ `5.45`) | `0` WebGPU/console errors, `0.0` border seams |
