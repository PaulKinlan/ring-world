# 2026-12-13 — `feat(render): mesh-ops smoothing, crease normals, Bezier lathe, edge bevel & v128 WASM kernel (#5855)`

- **Issue:** `#5855` (Wave 43-B1)
- **Branch:** `antigravity/feat-5855-mesh-ops-wasm`
- **Owns:** `packages/render/src/models/mesh-ops/**`, `docs/log/2026-12-13-feat-w43-render-mesh-ops-wasm.md`

## Scope & Implementation
- Spatial vertex welding (`weldVertices`) with quantized grid hashing and attribute preservation.
- Crease-angle area-weighted smooth normal computation (`computeCreaseNormals`) with configurable `creaseDeg` (default `38`), hard-edge splitting, deduplicated corner emission, and strict outward CW winding (`orientOutwardCw`, `frontFace: 'cw'`).
- Smooth cubic Bézier revolution/lathe generator (`latheBezierProfile`, `sampleCubicBezier2D`) and architectural chamfer/bevel helpers (`buildBeveledPrism`, `chamferBox`) for procedural artifacts, relics, and landmarks.
- Bounded zero-import `v128` (`f32x4`) WAT/WASM kernel (`packages/render/src/models/mesh-ops/wasm/mesh-ops-kernel.wat`, `(memory (export "memory") 4 256)`, `<= 4,096 B`) with fail-closed `try/catch` TS fallback.

## Checks & Budgets
- Pending implementation and paired `ABBA` `measureBudget` TS vs WASM benchmark.
