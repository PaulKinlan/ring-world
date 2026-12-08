# 2026-12-08 · fix(render/water,terrain): periodic 4096 m waves/ripples, cache growth & far-fade alignment, and coastal shoreline fix (`Closes #792`)

- **Tool / model:** Antigravity (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-792-water-detail-seam`
- **Issue:** `Closes #792`

## Root causes

Reproduced on Apple Metal 3 (`Chrome 159.0.8154.6`) against the three report views (`great-dusk-climb` at `alt=2` and `alt=120` across `ts0 = 0`, and `ref-from-the-ridge` at `alt=1000`):

1. **Vertical seam down `ts0 = 0` and every `4096 m` `detailOrigin` wrap:**
   - `WaterPass.#prepareFrame` wraps `tile.detailOrigin.xy` modulo `64 * TILE_BASE_M = 4096 m`, which divides every `RingSpec.circumferenceM` cleanly (`CIRC_QUANTUM_M = 262,144 = 64 * 4096`).
   - `GERSTNER_WAVES` in `packages/render/src/water/water.wgsl` (and its mirror in `math.ts`) used non-periodic wavelengths `[28.0, 17.5, 10.8, 6.4, 3.7]`, and `valueNoiseW` / `valueNoiseGradW` / `rippleFieldGrad` used non-periodic float hashes, causing a hard jump in wave elevation, normals, and capillary ripples wherever `detailOrigin` wrapped.
2. **Rectangular tan seabed poke-through and `3200..4800 m` bare-seabed ring:**
   - `WaterPass` defaults `initialQuality` to `'low'` and allocates `GpuWaterTileCache` in `init()` with `96` slots. When `encode(ctx)` ran at `ctx.quality = 'high'`, `#quality` updated without resizing the tile cache to `192` slots. On open-ocean views (`great-dusk-climb`), `> 96` wet tiles across levels `0..4` caused LRU eviction of visible foreground tiles whose ancestors had already been pruned by `worldgen-link.ts`, leaving rectangular tan `seabedMaterial` holes.
   - `WaterPass` defaulted `farFadeStartM = 3200`, `farFadeEndM = 4800` using 3D `length(camRelPos)`, whereas `TerrainPass` (`WATER_SUPPRESS_FLAT_BEFORE_M = 4800`) suppresses M1 flat water out to horizontal distance `4800 m` and fades it back in over `4800..5520 m` (`suppressBefore * 1.15`). That mismatch left a `1.6+ km` bare-seabed dead zone visible in `ref-from-the-ridge`.
3. **Coastal shoreline staircase outline and coarse-tile wave moiré:**
   - `WaterPass.#prepareFrame` routed mixed coastal tiles (`wetCount < WATER_SAMPLE_COUNT`) at `level >= 2` onto the stride-4 `16x16` coarse grid (`16..64 m` spacing), skipping past the 1-sample bank apron, and evaluated Gerstner waves below their Nyquist spacing on coarse tiles.
   - In `packages/render/src/terrain/terrain.wgsl`, `materialTex` dilates coastal sand 4 texels offshore while leaving deeper texels tagged as `waterMaterial`. At the 4-texel dilation frontier, bilinear filtering blends `0.5 * sand + 0.5 * waterMaterial`, escaping `isWaterTexel` (`< 0.08` tolerance) and drawing a 1-pixel dark-blue-grey staircase ring on the submerged seabed visible through `sceneCopyTex` refraction.

## Changes

- `packages/render/src/water/math.ts` & `packages/render/src/water/water.wgsl`:
  - Quantized `GERSTNER_WAVES` to exact `4096 m` integer harmonics `(126, 75)`, `(89, -217)`, `(-235, 298)`, `(602, -218)`, `(-277, -1072)` and wrapped phase via `fract(worldCoord * (1.0 / 4096.0))` for bit-exact continuity across `ts0 = 0` and every `4096 m` boundary.
  - Replaced float-hash capillary ripples and flow jitter with vectorized `hash4iW` integer-periodic noise (`periodMask = 511` at `0.125 cyc/m`, `2047` at `0.5 cyc/m`, and 3-4-5 rotated `(x - 0.75y, 0.75x + y)` with `periodMask = 1023`).
  - Matched `farFade` in `fsPrepass` and `fs` to horizontal `length(in.camRelPos.xy)`, added distance + per-wave Nyquist attenuation (`tile.detailOrigin.w = vertexStepM`) to eliminate coarse-tile wave moiré, and scaled shoreline `edgeWidth` with view distance (`max(baseEdgeWidth, distM * 0.0018)`).
- `packages/render/src/water/tiles.ts`:
  - Tracked `wetCount` on `ResidentWaterTile`.
  - Added exception-safe `GpuWaterTileCache.resize(newCapacity)` that allocates larger `surfaceBed`/`meta` arrays, re-uploads all resident slots in place, and destroys old textures only after migration succeeds.
- `packages/render/src/water/pass.ts`:
  - Aligned default `farFadeStartM = 4800`, `farFadeEndM = 5520` with `TerrainPass`'s `4800..5520 m` suppression fade.
  - Auto-resized `GpuWaterTileCache` in `#prepareFrame` when `ctx.quality` transitions to `'high'` (when no explicit `cacheCapacity` override is set).
  - Restricted the stride-4 `16x16` coarse grid to fully-wet open-water tiles (`slot.wetCount >= WATER_SAMPLE_COUNT`), keeping mixed shoreline tiles on the exact `64x64` terrain-aligned mesh, and passed per-tile `vertexStepM` in `detailOrigin.w`.
- `packages/render/src/terrain/terrain.wgsl`:
  - Added `sampleMatSuppressed` so suppressed coastal pixels with bilinear `waterMaterial` contamination (`suppressFrac > 0`, `mat.a < 0.78`, `waterClearanceM < 12.0`) replace water corners with `seabedMaterial` before bilinear interpolation, eliminating the 1-pixel dark staircase shoreline outline while keeping `#413` pure-water and dry-child morph behavior identical.
- `packages/render/src/water/{math,tiles,pass}.test.ts`:
  - Added unit tests for exact `4096 m` Gerstner periodicity, `GpuWaterTileCache.resize` migration + OOM rollback, default `96 -> 192` quality growth, `4800..5520 m` far-fade alignment, and fine-vs-coarse routing of mixed shoreline vs fully-wet tiles.

## Verification

- **Visual verification on real Apple Metal 3 (`Chrome 159.0.8154.6`, `1920x1080`, `quality=high`, full 12 hi-fi flags):**
  - `great-dusk-climb` (`alt=2`, `alt=120`, across `ts0 = 0`): vertical seam gone, zero rectangular seabed poke-through patches, zero coarse-tile wave moiré.
  - `ref-from-the-ridge` (`alt=1000`): bare-seabed dead-zone ring gone, dark-blue staircase shoreline outline completely eliminated, smooth turquoise coastal transition.
- **Metal 3 GPU benchmark (`pnpm bench --headless --duration 4 river-noon stormy-sea`, `apple · metal-3`, `0` errors):**
  - `river-noon` (`low`): `gpu.water` **`0.64 / 0.74 ms`** (p50/p95), `render.frame` `0.39 / 1.97 ms` (matches `#747` `0.62 / 0.70 ms`).
  - `stormy-sea` (`high`): `gpu.water` **`1.20 / 1.43 ms`** (p50/p95, right at `1.20 ms` hero budget), `render.frame` `0.42 / 2.21 ms`.
- **Checks:**
  - `node tools/check/src/cli.ts`: PASS
  - `pnpm --filter @arcward/render run typecheck`: PASS
  - `pnpm --filter @arcward/render run lint`: PASS (`0` issues)
  - `pnpm --filter @arcward/render exec vitest run --project node src/water/ src/terrain/`: PASS
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts src/terrain/pass.browser.test.ts`: PASS (`20/20` tests, `0` validation errors)
