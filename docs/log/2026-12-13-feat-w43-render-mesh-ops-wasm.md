# 2026-12-13 — `feat(render): mesh-ops smoothing, crease normals, Bezier lathe, edge bevel & v128 WASM kernel (#5855)`

- **Issue:** `#5855` (Wave 43-B1)
- **Branch:** `antigravity/feat-5855-mesh-ops-wasm`
- **Owns:** `packages/render/src/models/mesh-ops/**`, `docs/log/2026-12-13-feat-w43-render-mesh-ops-wasm.md`

## Implementation
- `packages/render/src/models/mesh-ops/weld.ts` (`202` LOC): `weldVertices` quantized spatial grid hashing with 27-neighbor exact Euclidean distance check (`tolerance = 1e-5` default), `preserveTags`/`preserveUvs` splits, and collapsed/zero-area triangle culling.
- `packages/render/src/models/mesh-ops/cw.ts` (`256` LOC): `orientOutwardCw`, `verifyOutwardCw`, `computeSignedVolume`, `computeVertexCentroid` enforcing Ringworld `frontFace: 'cw'` (`dot(cross(P1 - P0, P2 - P0), outward) > 0` across `'centroid'`, `'closed-volume'`, and per-triangle `'hints'` modes).
- `packages/render/src/models/mesh-ops/normals.ts` (`469` LOC): `computeCreaseNormals`, `computeCreaseNormalsTs`, `computeCreaseNormalsWasm` supporting configurable `creaseDeg` (`38` deg default), `'area'` and `'angle'` weights, hard-edge corner deduplication (`dot >= 0.9998`), and optional pre-orientation.
- `packages/render/src/models/mesh-ops/lathe.ts` (`325` LOC): `sampleCubicBezier2D`, `sampleBezierProfile2D`, `latheBezierProfile` generating smooth multi-segment cubic Bézier revolved hulls with arc-length `v` UVs, pole collapsing, explicit `hardAfter` / angle-based crease splits, and strict outward CW orientation.
- `packages/render/src/models/mesh-ops/bevel.ts` (`250` LOC) & `chamfer-box.ts` (`417` LOC): `buildBeveledPolygonRing`, `buildBeveledPrism`, and `chamferBox` (`bevelSegments = 1` crisp 45-degree chamfer or `>= 2` SDF-projected rounded fillets).
- `packages/render/src/models/mesh-ops/wasm/` (`mesh-ops-kernel.wat` `331` LOC, `build.ts`, `bytes.ts`, `runtime.ts` `232` LOC): zero-import bounded `v128` (`f32x4`) SIMD kernel (`1,432 B <= 4,096 B`, bounded `(memory (export "memory") 4 256)` = `256 KiB..16 MiB`) with fail-closed `CompileError` / `RangeError` / `> 16 MiB` fallback to pure TS.
- `packages/render/src/models/mesh-ops/types.ts` (`226` LOC) & `index.ts` (`58` LOC): shared `MeshGeometry` contract and `packMeshVec4Pair` 32-byte GPU vertex buffer packer.

## Checks & Paired Benchmark
- `node packages/render/src/models/mesh-ops/wasm/build.ts --check`: `mesh-ops-kernel.wasm: 1432 bytes (<= 4096)`, `0` imports, bounded `(memory 4 256)`.
- `packages/render/src/models/mesh-ops/mesh-ops.test.ts` (`7/7` passed): parity `< 1e-5` between TS and `v128` WASM across crease boxes, Bézier lathes, beveled prisms, and filleted boxes; verified `RangeError` past 256 pages, `CompileError` fail-closed `null`, and `setMeshOpsWasmEnabledForTests(false)` fallback parity.
- Paired `ABBA` `@arcward/perfkit` `measureBudget` (`13,068` triangles, `6,800` vertices, filleted box corner-normal pass):
  - TS reference: `1.5425 ms` mean (`1.6141 ms / 1.4710 ms`)
  - WASM `v128` (`f32x4` SIMD): `0.2755 ms` mean (`0.2736 ms / 0.2775 ms`, `normalisedMs = 0.2736 ms`, `runnerFactor = 1.00`, budget `< 15 ms`) -> **`5.60x` speedup** (`-82.1%`).
