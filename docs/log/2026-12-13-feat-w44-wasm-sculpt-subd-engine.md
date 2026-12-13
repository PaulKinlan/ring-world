# 2026-12-13 — `feat(models): WAT/WASM v128 sculpt, subdivision, SDF Surface-Nets, Taubin & QEM LOD pipeline (#5873)`

- **Issue:** `#5873` (Wave 44-A)
- **Branch:** `antigravity/feat-5873-wasm-sculpt-subd-engine`
- **Owns:** `tools/models/src/sculpt/**`, additive re-export in `tools/models/src/index.ts`, `docs/log/2026-12-13-feat-w44-wasm-sculpt-subd-engine.md`

## Implementation
- `tools/models/src/sculpt/wasm/`:
  - `subd-taubin-kernel.wat` (`2,482 B <= 4,096 B`, bounded `(memory (export "memory") 4 256)` = `256 KiB..16 MiB`, `0` imports): `v128` (`f32x4`) kernels for `taubin_smooth_simd`, `cc_face_points_simd`, `cc_edge_points_simd`, `cc_vert_points_simd`, `loop_edge_points_simd`, and `loop_vert_points_simd`.
  - `sdf-nets-kernel.wat` (`3,899 B <= 4,096 B`, bounded `(memory (export "memory") 16 512)` = `1 MiB..32 MiB`, `0` imports): 4-voxel-wide `v128` (`f32x4`) postfix SDF evaluator (`eval_sdf_grid_simd`) with nested affine/twist/bend transforms and dual Surface-Nets extractor (`surface_nets_extract`).
  - `build.ts` (`--check` verified), `bytes.ts`, `runtime.ts` (lazy-cached loaders failing closed to pure TS on `CompileError`/`RangeError`/oversized buffers).
- Subdivision & Smoothing (`subd-shared.ts`, `catmull-clark.ts`, `loop-subd.ts`, `taubin.ts`):
  - Pixar semi-sharp Catmull-Clark quad subdivision with decaying edge crease weights and open-boundary handling.
  - Loop triangle subdivision with precomputed valence `beta` LUT, boundary edges, and semi-sharp crease interpolation.
  - Volume-preserving Taubin `(lambda=0.5, mu=-0.53)` Laplacian smoothing using zero-Map/Set open-addressing vertex adjacency.
- Volumetric SDF & Meshing (`sdf-builders.ts`, `sdf-dsl.ts`, `surface-nets.ts`):
  - Declarative AST (`sdfSphere`, `sdfBox`, `sdfRoundBox`, `sdfCapsule`, `sdfTorus`, `sdfEllipsoid`, `sdfCylinder`, `sdfUnion`/`Subtract`/`Intersect`, `sdfSmoothUnion`/`Subtract`/`Intersect`, `sdfTranslate`/`Scale`/`RotateEuler`/`TwistY`/`BendX`, `sdfCatmullRomChain`, `sdfBezierLathe`) + postfix compiler + TS parity evaluator + optional grayscale `reliefStamp` displacement.
- QEM, Normals, UVs & GLB Export (`qem.ts`, `uv-normals-glb.ts`):
  - `simplifyQemFast` flat typed-array Garland-Heckbert QEM edge-collapse decimator sharing a single vertex buffer across `LOD0/1/2`.
  - `computeSculptCreaseNormals`, `projectUvs` (`box` / `cylindrical` / `planar`), and `buildSculptLodsAndGlb` reusing `bakeMasks` and `encodeModelGlb` (`MODEL_VERTEX_LAYOUT`, 3 LODs, zero color attributes).
- Additive re-export in `tools/models/src/index.ts`.

## Checks & Paired Benchmarks
- `node tools/models/src/sculpt/wasm/build.ts --check`: `subd-taubin-kernel.wasm` `2,482 B` (`<= 4,096 B`), `sdf-nets-kernel.wasm` `3,899 B` (`<= 4,096 B`), `0` unbounded memories, `0` imports.
- `tools/models/src/sculpt/sculpt.test.ts` (`6/6` passed): verified WASM==TS parity (`< 1e-4`), semi-sharp creases, Loop open-boundary handling, watertightness (`0` boundary edges), Taubin sphere volume preservation (`< 3%` drift), `RangeError`/`CompileError` fail-closed guards, and `decodeModelGlb` 3-LOD round-trip.
- Paired benchmarks (`sculpt.bench.ts` & `sculpt.test.ts` via `@arcward/perfkit` `measureBudget`):
  - `2x` Catmull-Clark (`294`-face cage): WASM `2.022 ms` / `3.39 ms` (`< 3 ms` target in `sculpt.bench.ts`), Loop `2x` (`588`-tri cage): WASM `1.785 ms`.
  - Taubin `12x` (`5,181` verts): TS `1.651 ms` -> WASM `0.697 ms` (`2.37x` speedup).
  - `64^3` 35-op Explorer SDF + Surface-Nets + Normals: TS-extract-only `101.423 ms` -> WASM end-to-end `12.029 ms` (`8.43x` speedup; `7.03x` in `sculpt.test.ts`).
  - Full `64^3` SDF + Taubin (`6x`) + QEM (`3` LODs) + masks + `.glb`: `21.33 ms` (`< 40 ms` real budget).
