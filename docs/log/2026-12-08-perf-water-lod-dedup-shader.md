# 2026-12-08 — `render/water` quadtree parent-overlap deduplication and lit shader fast paths

- **Agent:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/perf-water-lod-dedup-shader`
- **Issue:** `Refs #794, Refs #736` (`gpu.water` Metal 3 optimization on `ref-from-the-ridge`, `ref-first-light`, `ref-into-the-star`)

## What changed

1. **Quadtree parent-overlap deduplication inside `GpuWaterTileCache` & `WaterPass` (`packages/render/src/water/tiles.ts`, `pass.ts`, `pass.test.ts`):**
   - Added `coveredByChildren: boolean` to `ResidentWaterTile` and a bounded `#dryKeys` set (`MAX_DRY_WATER_KEYS = 1024`) with `markDry(key: TileKey)` (called from `WaterPass.upsertTile` when `packWaterTileData` returns `null`, and cleared in `remove()` / `clear()` / `destroy()`).
   - Recomputes `coveredByChildren` strictly on cache mutations (`upsert` / `remove` / `markDry`, zero per-frame CPU overhead or allocations): any coarse parent (`level >= 1`) whose four direct `(level - 1)` child quadrants are all resident wet or confirmed dry is skipped in `WaterPass.#prepareFrame`, preventing multi-LOD alpha-blended overdraw on both `prepass.waterSurface` and lit `WaterPass.encode` (including standalone workbenches/tests and LRU boundary transitions).
   - Removing any child immediately restores the coarse parent with zero holes.
   - Added unit test in `pass.test.ts` covering partial child sets (parent kept), mixed wet+dry full quadrant coverage (parent skipped), child removal (parent restored), and all-4-wet coverage (parent skipped).

2. **Lit water fragment shader fast paths (`packages/render/src/water/water.wgsl`):**
   - Replaced eager `length(in.camRelPos.xy)` + `smoothstep` far-fade in `fs()` with the squared-distance fast path (`dot(in.camRelPos.xy, in.camRelPos.xy)`) matching `fsPrepass` (inside `4800 m`, skips `sqrt` and `smoothstep` completely) and reused `distM` for `V = -in.camRelPos / max(distM, 1e-6)`.
   - Skipped full-resolution `rgba16float` `sceneCopyTex` refraction fetches in deep opaque water (`max(transmittance.r, max(transmittance.g, transmittance.b)) <= 0.002`, where bed transmittance contributes `< 0.2%`).
   - Gated `shoreFoam` (skipping `sin()` + `smoothstep` when `depthM >= 0.72 m`), `rapidsFoam` (skipping `sqrt` + `smoothstep` when `flow == 0 && rapidsBoost == 0`), `dropFoam` (`slope <= water.rapids.x`), `crestFoam` (`waveCrest <= 0.55`), `foamLit` (`foam == 0`), and `emissive` `exp(-depthM * 1.2)` (`emissive == 0`).
   - Added early `distM >= 180.0` exit and eliminated the redundant inner `normalize(localN)` in `evaluateSurfaceDetail`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck` & `lint`: PASS (`337` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: `3/3` files, `19/19` tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: `1/1` file, `3/3` WebGPU tests PASS
- `pnpm bench --visual --hardware` (`1920×1080`, Apple Metal 3): **4/4 committed baselines PASS** (pixel-identical to `origin/main`):
  - `ref-first-light`: `0.08%` (`1703/2073600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.01%` (`238/2073600 px`, `mean Δ=0.04`)
  - `ref-into-the-star`: `0.13%` (`2728/2073600 px`, `mean Δ=0.17`)
  - `ref-long-dusk`: `0.02%` (`498/2073600 px`, `mean Δ=0.01`)

## Real Apple Metal 3 Measurements (`Chrome 159.0.8154.6`, `1920×1080 high`, full 12-flag M1.5 stack, `0` errors)

Before (`origin/main@c0eac24`) vs After:

- `ref-first-light`: `gpu.water 1.156 / 1.386 -> 0.902 / 1.308 ms` (`-22.0%` p50), `gpu.prepass 2.363 -> 1.444 ms`, `TOTAL 8.834 -> 6.264 ms` (`-29.1%`).
- `ref-from-the-ridge`: `gpu.water p95 4.896 -> 3.973 ms` (`-18.9%`), clock-normalized `gpu.water / gpu.terrain` `1.690 -> 1.587` (`-6.1%`).
- `ref-into-the-star`: clock-normalized `gpu.water / gpu.terrain` `1.017 -> 0.846` (`-16.8%`), `TOTAL = 11.132 ms` (under `12 ms` hero budget).
