# 2026-12-08 — Fix #691 (`packages/render/src/terrain` cache, depth-probe, mesh, and surface-materials guards)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #691 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-691-render-terrain-cache-materials-guards`

## What I did

Audited `packages/render/src/terrain/**` (excluding PR #600's `{pass,select,stream,workbench,queue*}.ts` and preserving `obs.gauge` unchanged) and fixed concrete lifecycle, arithmetic, and bounds bugs across 7 files:

1. **`packages/render/src/terrain/cache.ts`**:
   - Guarded `UploadBudget` against non-finite limits and negative/non-finite byte requests (previously `tryConsume(NaN)` set `#usedBytes = NaN`, permanently disabling per-frame upload budgets).
   - Guarded `qualityTerrainConfig`, `TileLayerPool`, and `GpuTileCache` against non-finite/fractional capacity and frames (previously `touch(..., NaN)` permanently pinned slots and non-finite `capacity` threw `RangeError` or passed fractional `depthOrArrayLayers`).
   - Added partial-allocation cleanup in `GpuTileCache.#createTextures`, created replacement textures before destroying old ones in `reconfigure`, and bounds-checked `uploadLayer(layer, ...)`.
   - Guarded `clampHalfFinite` and the software `floatToHalf` slope path so `NaN` heights clamp to finite zero slopes instead of half-`NaN`.
2. **`packages/render/src/terrain/depth-probe.ts`**:
   - Destroyed prior GPU buffers on re-`init()` and added `#initToken` + `#readGen` fencing so `destroy()` racing with `init()` or `mapAsync` never leaks GPU buffers or corrupts a subsequent session's `#reading` flag.
   - Wrapped `getMappedRange()`..`unmap()` in `try/finally` and sanitized non-finite pixel coordinates.
3. **`packages/render/src/terrain/mesh.ts`**:
   - Validated positive integer `quads`, Uint16 vertex-count cap (`<= 65535`), and positive integer divisor `step` in `buildTerrainGridMesh` / `buildTerrainCoarseIndices` to prevent infinite loops and out-of-bounds indices.
4. **`packages/render/src/terrain/materials.ts`**:
   - Guarded `linearToSrgbByte`, `packTerrainMaterials`, and `packTerrainMaterialsRgba8Srgb` against non-finite channel/roughness values and non-integer material IDs.
5. **`packages/render/src/terrain/materials/ktx2.ts`**:
   - Fixed JS `>>>` mod-32 shift wrap in `ktx2Bc5MipLayout` for `level >= 32`, capped `parseKtx2Bc5Header` `levelCount` to `floor(log2(max(width, height))) + 1`, and cancelled `reader` in `inflateZlib` on oversized payloads.
6. **`packages/render/src/terrain/materials/library.ts`**:
   - Guarded `options.maxConcurrency` with `Number.isFinite` (previously `NaN` spawned 0 workers), made `setQuality()` a no-op after `destroy()`, cleaned up `nextNormal` if `nextHr` creation throws, validated `generateRgbaMipChain` dimensions, and cancelled `!res.ok` fetch bodies.
7. **`packages/render/src/terrain/materials/weights.ts`**:
   - Added non-finite guards in `clamp`, `smoothstep`, `computeTriplanarWeights`, `heightBlendWeights`, and `evaluateStrataTint`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck` & `lint`: PASS (`tsc --noEmit`, `biome check .`, 277 files, 0 issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: PASS (**8/8** files, **55/55** tests in `368 ms`; mixed coastal tile bake `best=0.375 ms, median=0.390 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/materials/materials.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts`: PASS (**2/2** files, **4/4** tests in `1.86 s`)
