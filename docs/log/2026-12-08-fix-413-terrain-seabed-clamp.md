# 2026-12-08 — fix #413: opt-in carved seabed preservation in terrain

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#413` (`bug(render/terrain): sampleHeight clamps carved seabeds to waterLevel, clipping Gerstner sea wave troughs`)
Branch: `antigravity/fix-413-terrain-seabed-clamp` (off `origin/main` `6b4c696`).

## Root cause

Two places flattened submerged sea tiles (`h < WATER_LEVEL_M = 0`) to a flat M1 water plane:
1. `packages/render/src/terrain/cache.ts` (`bakeTerrainLayer`): unconditionally replaced all-water tile heights with `sentinelM = waterLevelM - 1e-3` (zero slope, M1 water albedo) and clamped mixed tile heights to `Math.max(heights[i], waterLevelM)`.
2. `packages/render/src/terrain/terrain.wgsl` (`sampleHeight`, `sampleCoarseHeight`): unconditionally clamped sampled vertex heights to `max(r, waterLevel)` and tagged `r < waterLevel` vertices with `waterMask = 1.0`.

Additionally, `TerrainPass.#lookupTileHeightBounds` in `packages/render/src/terrain/pass.ts` clamped the lower vertical tile bound up to `WATER_LEVEL_M`, which could cull deeply carved near seabeds when viewed steeply from low elevation.

## Changes

- `packages/render/src/terrain/cache.ts`: added optional trailing `preserveSeabed = false` argument to `bakeTerrainLayer` and `GpuTileCache` constructor, plus `GpuTileCache.setPreserveSeabed(enabled)`. When `false` (default), M1 behavior is unchanged. When `true`, raw carved depths (including negative seabed heights and elevated upland `> waterLevelM` texels) and true central-difference slopes are retained; exact `0.0 m` water-tagged sea texels clamp to `sentinelM` (`-0.001 m`) so distant M1 flat-water restoration still detects them; and unfilled/all-water seabed texels resolve to `coastalFallbackId` (sand) so exposed refracted seabeds avoid M1's flat water albedo while `shoreWater = 1.0` restores `terrain.waterMaterial` beyond the suppression radius.
- `packages/render/src/terrain/terrain.wgsl`: packed the opt-in radius into the existing unused `terrain.detail.y` lane (no layout growth; both `#152` `buildTerrainShaderWgsl` anchor lines left intact). Added `resolveWaterSample(r, waterLevel, suppressWater)` preserving bit-for-bit M1 behavior when `suppressFlatWaterBeforeM === 0`, rendering unclamped raw carved seabed with `waterMask = 0.0` (so both `fs` and `#152`'s `fsPrepass` emit seabed normals/flags cleanly) throughout horizontal post-morph distance `[0, suppressBefore]`, and ramping smoothly back to M1 flat water across `[suppressBefore, suppressBefore * 1.15]` using shared post-morph `(ds, du)` so adjacent LOD tile edges match without cracks.
- `packages/render/src/terrain/pass.ts`: added `suppressFlatWaterBeforeM?: number` on `TerrainPassOptions` (default `0`), getter `suppressFlatWaterBeforeM`, and dynamic setter `setSuppressFlatWaterBeforeM(distanceM)` (sanitizing negative/`NaN` to `0` and `Infinity` to `1e20`, uploading `paramsData[9]`, and resetting streamer + cache only when toggling across `0 <-> > 0`). Updated `#lookupTileHeightBounds` to keep raw lower `slot.minH - margin` when suppression is active while keeping `maxH >= WATER_LEVEL_M`.
- `packages/render/src/terrain/cache.test.ts` & `packages/render/src/terrain/pass.browser.test.ts`: regression tests for `bakeTerrainLayer(..., preserveSeabed)` (Node) and WebGPU reversed-Z `DepthProbePass` rendering verifying clamped M1 ocean (`drawnH ≈ 0 m`, blue-green) when `suppressFlatWaterBeforeM = 0`, unclamped `-12 m` carved seabed (`drawnH ≈ -12 m`, warm coastal sand fallback) when `suppressFlatWaterBeforeM = 500`, distant flat-water restoration (`drawnH ≈ 0 m`) past `d * 1.15`, and dynamic `setSuppressFlatWaterBeforeM` toggling/sanitization.

## Verification

- `pnpm exec biome check packages/render/src/terrain/{cache,cache.test,pass,pass.browser.test}.ts` — PASS (`4` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/{cache,select,stream,materials}.test.ts` — PASS (`4/4` files, `30/30` tests, `290 ms`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/pass.browser.test.ts` (headless Chromium, `apple · metal-3`) — PASS (`1/1` file, `14/14` tests, `5.45 s`; golden `8/9216`, fly path `uploaded=339, resident=256/256`, great-ring seam `23/9216`, CPU `total=0.237 ms`, `terrainPass=0.219 ms`).
- Verified `#152` `buildTerrainShaderWgsl` anchor lines (`  @builtin(position) pos: vec4<f32>,` and `  let color = shadedAlbedo * hemi + diffuse + spec;`) remain intact in `terrain.wgsl`.

## Round 2 (Copilot review fixes)

Addressed all three valid round-1 Copilot review threads on PR `#426`:
1. **`packages/render/src/terrain/cache.ts` (boundary seam consistency):** skipped the tile-private 4-texel coastal boundary fallback when `preserveSeabed` is `true` so adjacent mixed and all-water tiles stay edge-consistent along shared submerged borders (`accumulateEdgeRestricted` remains active). Added an adjacent mixed-tile vs all-water-tile shared-edge byte-equality regression test in `packages/render/src/terrain/cache.test.ts`.
2. **`packages/render/src/terrain/cache.ts`, `pass.ts`, `terrain.wgsl` (`pIsWater` preservation):** kept source water-tagged texels encoded as `waterMaterial` in `materialTex` even when `preserveSeabed` is `true` so `pIsWater` filtering during LOD morphing continues to reject all-water parents (preventing dry children morphing toward water parents from turning into coastal sand beyond `fadeEnd`). Added `seabedMaterial: vec4<f32>` to `TerrainParams` (`TERRAIN_PARAMS_FLOATS`: `12 -> 16`, populated via `resolveCoastalFallbackMaterial`), passed post-morph `suppressWater` in `VOut.cylAndMorph.w`, and blended water-tagged submerged texels toward `terrain.seabedMaterial` in `fs` only after `morph` and `shoreWater`.
3. **`packages/render/src/terrain/terrain.wgsl` (per-corner fade suppression across LOD transitions):** added `suppressWaterAt` and `suppressWaterAtCorner` (evaluating `(origin + gx * stepM) - frame.originToCamera` per source grid corner before interpolation, matching adjacent tiles without rounding drift) in both `sampleHeight` (1-tap and 4-tap bilinear) and `sampleCoarseHeight` (stride-2 coarse triangles for both `residentIsCoarse` and coarse parents) so level-2/level-3 transitions stay seamless when `[d, 1.15 * d]` spans the boundary.

Added two WebGPU reversed-Z regression tests in `packages/render/src/terrain/pass.browser.test.ts` covering dry-child / all-water-parent morph material isolation beyond `fadeEnd` and analytical stride-2 coarse triangle height agreement across `s = 1024 m` (both with and without level-2 children loaded) when `[960, 1104] m` overlaps the boundary.

### Round 2 verification

- `pnpm exec biome check packages/render/src/terrain/{cache,cache.test,pass,pass.browser.test}.ts` — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/{cache,select,stream,materials}.test.ts` — PASS (`4/4` files, `30/30` tests, `271 ms`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/pass.browser.test.ts` (headless Chromium, `apple · metal-3`) — PASS (`1/1` file, `16/16` tests, `5.72 s`; golden `8/9216`, fly path `uploaded=339, resident=256/256`, great-ring seam `23/9216`, CPU `total=0.220 ms`, `terrainPass=0.202 ms`).
- Both `#152` `buildTerrainShaderWgsl` anchor lines confirmed intact in `terrain.wgsl`.
