# 2026-12-08 — M2 smooth volume mesher & atlas pool core (`m2-digging-mesh`, `Refs #516`)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/m2-digging-mesh` (merged `origin/main` at `1eb19b5`, zero conflicts)
- **Task spec:** `docs/tasks/m2-digging-mesh.md` (merged in `PR #495` at `d690e44`, milestone M2, wave 10)
- **Tracking:** `Refs #516` (PR 1 of 2 — ships the pure CPU Naive Surface Nets mesher and GPU atlas sub-allocator cleanly; `#516` stays open per `AGENTS.md` step 8 until PR 2 lands `digging.wgsl`, `DiggingPass`, WebGPU browser test, and standalone workbench).

## What is staged (strictly under `packages/render/src/digging/**`)

- **`types.ts`**: shared constants (`DIG_FLAG = 'digging'`, `DIG_FOUNDATION_FLAG = 0x80`, `DIG_MATERIAL_MASK = 0x7f`, `DIG_VERTEX_STRIDE_BYTES = 20`, `DIG_MAX_UPLOADS_PER_FRAME = 4`, `DIG_UPLOAD_SLICE_MS = 0.5`, `UNTOUCHED_FACE`), structurally accepting `m2-digging-volume`'s `PaddedChunkField` (`{ size, sdf, material }`, row-major `idx = (lh * size + lu) * size + ls`, `sdf >= 0` solid by default matching `heightAt - h`) with optional `pad`, `voxelSizeM`, `subsample` (`1 | 2`), `positiveIsSolid`, `foundationMaterialId`, `untouchedFaces`, `originH`, `heightAt`, and `normalAt`.
- **`surface-nets.ts`**: pure, deterministic, zero-DOM Naive Surface Nets isosurface extractor (`meshDensityChunk`) with reusable `DigMesherScratch` workspace and `packDigVertices` (20-byte interleaved `f32x3 pos + snorm8x4 normal + u8 material + 3 B pad`).
  - Fast-path exits with empty buffers for uniformly solid or air chunks.
  - Uses a half-open edge lattice `[pad, pad + span)` with dual cells across `[pad - step, pad + span)` (`size = span + 2` samples per axis at `pad = 1, step = 1`, e.g. `18³` for `16³` or `34³` for `32³`). Each vertex's position, trilinear outward-into-air normal, and dominant solid material come strictly from its cell's own 8 corners so neighbouring chunks stitch with 0 m gap, identical normals, and zero duplicate triangles.
  - Winding follows `decision 2026-12-08-render-pass-conventions` (`frontFace: 'cw'` in the mirrored camera-relative frame: `(v1 - v0) x (v2 - v0)` points outward from solid into air, matching `packages/render/src/terrain/mesh.ts`). Quads split along the shorter diagonal and drop zero-area degenerate triangles.
  - Supports untouched horizontal perimeter height-field snapping (`UNTOUCHED_FACE` + `heightAt`/`normalAt`), `DIG_FOUNDATION_FLAG` tagging, `Int8Array` or `Float32Array` inputs, negative-inside polarity (`positiveIsSolid: false`), and `subsample: 2` half-resolution far-LOD extraction.
- **`atlas-pool.ts`**: deterministic first-fit `SpanAllocator` with eager neighbour coalescing and fixed-capacity `DigAtlasPool` for vertex/index GPU buffers (in-place reuse when fitting existing capacity, coalescing growth with atomic rollback to exact prior spans on capacity exhaustion, slot release on empty mesh, idempotent `destroy()`).
- **`surface-nets.test.ts` & `atlas-pool.test.ts`**: 11 pure Node tests covering empty fast-path, planar floor/ceiling winding within `1e-4 m`, negative-solid flip, quantised `Int8Array`, watertight 2-manifold spherical cavity and horizontal tunnel, exact cross-chunk seam position + normal continuity, perimeter height-field snap and foundation flag tagging, byte-identical determinism, `subsample: 2` LOD, `packDigVertices`, dimension validation, noisy `32³` extraction budget, span alignment/coalescing/double-free rejection, and `DigAtlasPool` lifecycle.

## Local verification (CPU-only, zero Mac GPU)

- `pnpm exec biome check packages/render/src/digging/` — 0 errors, 0 warnings.
- `pnpm --filter @arcward/render typecheck` — pass.
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/surface-nets.test.ts src/digging/atlas-pool.test.ts` — 2/2 files, 11/11 tests pass (`[m2-digging-mesh] 32^3 noisy chunk median 1.507 ms (max 1.702 ms)` vs `2.0 ms` worker budget; fake `queue.writeBuffer` enforces WebGPU TypedArray element-count semantics).
- `d37e5d0` (initial branch prior to `1eb19b5` merge) also passed full Linux CI (`check: SUCCESS`, `Workers Builds: SUCCESS`).
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).

## Next steps (follow-up commits or PR once `PR #495` & `PR #498` merge)

1. Add `digging.wgsl`, auto-discovered `DiggingPass` (`flag = 'digging'`, implementing `FrameHookPass` with `fsPrepass`, `CYLINDER_MATH_WGSL`, triplanar shading, dark smooth foundation look, and bounded `4` uploads / `0.5 ms` frame drain), and `pass.browser.test.ts`.
2. Add standalone `packages/render/workbench/digging.html` and `tools/bench/gpu-checks/m2-digging-mesh.ts` with real-GPU screenshots and timings.
3. Link the approved GitHub tracking issue and add `m2-digging-mesh` integration against `m2-digging-volume`.
