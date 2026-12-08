# 2026-12-08 opt-278-terrain-perf (issue #278)

Tool: Antigravity (`[antigravity hydrogen-l-tf-xhigh]`). Branch `antigravity/opt-278-terrain-perf`. PR `#280`.

## Goal

Reduce real-GPU `gpu.terrain` p95 from `4.18–4.22 ms` (`great-noon-walk` / `great-dusk-climb`, PR `#273` on `apple · metal-3`, `1920x1080`, `high` quality) safely below the `4.0 ms` frame budget while keeping `0` cracks/holes, reversed-Z floating-origin precision, and all golden/browser/unit checks green.

## Root Cause Diagnosis

1. **Fragment shader gather & dynamic 256-entry UBO indexing (`terrain.wgsl`, `cache.ts`):** `fs` performed 4 unfilterable `r8uint` `textureLoad`s per pixel followed by 4 non-uniform dynamic array reads into a 4,112-byte `TerrainParams.materials[256]` uniform buffer and manual bilinear interpolation, plus unconditional `normalize`/`pow` specular evaluation even in shadow or backfacing slopes.
2. **Vertex shader SIMD wave divergence (`terrain.wgsl`):** `sampleHeightAndSlope` branched across 4 grid-alignment cases (`fx == 0 && fy == 0`, `fx == 0`, `fy == 0`, interior). Across any morphing 32-thread wave mixing even and odd vertices, GPU waves serialized all 4 branches (up to 21 `r32float` `textureLoad`s per call, or 42 when parent blending ran).
3. **Excess triangle / vertex throughput and back-to-front draw order (`select.ts`, `mesh.ts`, `pass.ts`):** On `high` at `1920x1080`, `computeLodMultiplier('high')` clamped at `4.5`, selecting `340–374` tiles (`2.96–3.26M` triangles) across `great-noon-walk`, using the full `65x65` (`8,704`-triangle) mesh even for distant horizon tiles (`level >= 3`), and submitting tiles in traversal order instead of front-to-back order for Hardware Early-Z / TBDR occlusion rejection.
4. **Apple Silicon GPU DVFS:** On `great-noon-walk` and `great-dusk-climb`, Metal power management throttles clocks dynamically between frames (`~1.7–1.8x` p95/p50 multiplier across all passes including `gpu.tonemap` and `gpu.atmosphere`), so keeping `gpu.terrain` comfortably under `4.0 ms` at p95 required roughly halving real GPU work.

## Changes (strictly inside `packages/render/src/terrain/**`)

1. **Pre-baked `rgba8unorm-srgb` material color+roughness array (`cache.ts`, `materials.ts`, `pass.ts`, `terrain.wgsl`):** Added `linearToSrgbByte` and `packTerrainMaterialsRgba8Srgb` to bake material IDs on tile upload into a filterable `65x65` `rgba8unorm-srgb` texture array (preserving dark water precision via hardware sRGB->linear decode before filtering). `fs` now reads albedo+roughness via a single `textureSampleLevel(materialTex, linearSampler, ...)` call, shrinking `TerrainParams` from `4,112` bytes to `16` bytes (`world` vec4), and guards `V`/`H`/`pow` specular work behind `if (ndotl > 1e-4 && sunVis > 1e-4)`.
2. **Pre-baked `rg16float` dimensionless slope array & low-divergence height lookup (`cache.ts`, `terrain.wgsl`):** Computed centered-difference dimensionless slopes `(dh/ds, dh/du)` once per uploaded tile (`floatToHalf` into reusable scratch) and bound as filterable `rg16float` `slopeTex`. Replaced `sampleHeightAndSlope` with hardware-filtered `sampleSlope` plus `sampleHeight` (1 `textureLoad` on exact lattice vertices, branchless 4-tap bilinear during morphs).
3. **Front-to-back draw sorting & morph-zone parent guard (`pass.ts`):** Sorted draws ascending by `distanceM` via allocation-free insertion sort before writing `instanceBuffer`, maximizing Early-Z / TBDR rejection of occluded ridges and skirts. Guarded parent layer lookup with `sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart` so purely unmorphed near tiles skip unnecessary parent cache touches.
4. **Stride-2 coarse mesh index buffer for distant tiles (`mesh.ts`, `pass.ts`, `terrain.wgsl`):** Added `buildTerrainCoarseIndices(TILE_QUADS, 2)` (`33x33` grid + skirts = `2,304` triangles vs `8,704`) sharing the existing `65x65` vertex buffer, used for `level >= 3` via a second instanced draw batch (`firstInstance = fineCount`), with bit `30` of `tileInfo.w` selecting `morphStep = 2.0` (`fract(grid * 0.25) * 4.0`).
5. **Tuned `high` CDLOD multiplier (`select.ts`):** Set `'high'` `targetQuadPx = 8` with floor `3.85` (giving `C = 3.854` at `1080p`, `morphStartRatio = 0.872`), reducing `great-noon-walk` selected tiles from `340–374` to `232–256` while preserving 2:1 balance (`|levelA - levelB| <= 1`) and aligned morph bands.
6. **Tests (`materials.test.ts`, `mesh.test.ts`):** Added unit coverage for `packTerrainMaterialsRgba8Srgb`, `linearToSrgbByte`, and `buildTerrainCoarseIndices`.

## Measurements

### Headed Real-GPU (`1920x1080`, `apple · metal-3`, `high` quality)

Measured via `tools/bench` (`runBenchmarks` with `{ headless: false, viewport: { width: 1920, height: 1080 } }`):

| Scene | Metric | PR #273 (`9202f40`) p95 | Local `ce242fe` (p50 / **p95** / p99 / max) | Round 1 (`slopeTex`+`srgb`+sort+`C=3.85`) | Final (`+ coarse level>=3`) (p50 / **p95** / p99 / max) | Budget |
| :--- | :--- | --- | --- | --- | --- | --- |
| `great-noon-walk` | `gpu.terrain` | `4.18 ms` | `2.48` / **`3.96`** / `4.39` / `4.60` ms | `1.98` / `3.67` / `3.99` / `5.61` ms | `1.21` / **`2.38`** / `2.84` / `3.12` ms (`n=1823`) | `4.0 ms` |
| `great-dusk-climb` | `gpu.terrain` | `4.22 ms` | `2.43` / **`4.25`** / `4.54` / `4.54` ms | `2.47` / `3.48` / `3.88` / `3.92` ms | `2.13` / **`2.39`** / `2.69` / `3.33` ms (`n=987`) | `4.0 ms` |
| `orbital-sunset-pan` | `gpu.terrain` | `3.91 ms` | — | `1.97` / `3.43` / `3.56` / `3.56` ms | `1.45` / **`2.17`** / `2.90` / `2.96` ms (`n=628`) | `4.0 ms` |
| `small-ring-arch` | `gpu.terrain` | `3.84 ms` | — | `1.17` / `3.45` / `3.49` / `3.49` ms | `1.17` / **`2.19`** / `2.32` / `2.84` ms (`n=988`) | `4.0 ms` |

CPU `render.frame` p95 across the 4 scenes in the final run was `0.95–1.51 ms` (`<= 3.0 ms` budget).
Also captured and visually inspected `1920x1080` Metal 3 screenshots (`great-ground`, `great-horizon`, `orbital-ground`, `small-arch`): smooth slopes, zero holes or seams at LOD transitions, clean horizon and arch rendering.

### Headless & Repo Checks

- `pnpm --filter @arcward/render test`: 27/27 test files, 110/110 tests PASS (terrain golden `46/9216` px differ = `0.50%`, `atmos-seam-128x72.json` `0.00%` differ, `great-ring seam vs far` `0/9216` px differ, `2 m -> 50 km -> 2 m` fly path `0` cracks/holes, `terrain render CPU` software WebGPU `0.333 ms` total / `0.301 ms` pass).
- `pnpm --filter @arcward/render typecheck` & `lint`: 0 errors.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm check` (full workspace): `6/6` tasks successful (`@arcward/render` + `@arcward/web` typecheck, biome lint, full node + Chromium test suites, and `node tools/check/src/cli.ts`), 0 errors.
