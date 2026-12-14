# 2026-12-14 — feat #6183: Soften pointy terrain ridge cusps, coarse LOD spikes, and normal faceting

## Diagnosis

In response to user feedback (*"landscape sometimes looks far too pointy"*), inspecting `packages/render/src/terrain/` without touching deterministic `packages/worldgen` elevation heights revealed three rendering-side contributors:

1. **Unfiltered height peaks on sharp `ridged2` cusps and coarse CDLOD tiles:** `1 - |noise|` cusps and coarse `stride 2/4` grid vertices shoot upward as needle-like 1-texel pyramid peaks when surrounding neighbors drop into valleys.
2. **Distant terrain ridge specular spikes (`terrain.wgsl`):** `landSpec` carried up to `0.32` specular weight with no distance calm-down beyond `180 m`, highlighting sharp crest edges on steep hills and mountain ridges.
3. **Aggressive mid/far normal noise perturbation (`surface-helpers.wgsl`, `terrain-material.wgsl`):** `cragSlope` gradients (`0.14 / 0.13 / 0.09`) sharpened distant crest normal contrast on steep rock faces.

An initial prototype placed the cusp filter in `terrain.wgsl` `@vertex`, which regressed live Metal 3 `gpu.terrain` on `macbook-into-the-ground-high` (`3.48 -> 6.92 ms`) and `macbook-coastal-high` (`3.99 -> 5.90 ms`) due to per-frame shadow/prepass/color vertex `textureLoad` pressure, and lowered `sampleSlopeSmoothC1` ramp distance (`18 -> 6 m`), which forced 4-tap cubic filtering across close foreground pixels. Moving cusp softening to tile-upload time (`GpuTileCache`) eliminated runtime GPU overhead (`0.000 ms`) while restoring `gpu.terrain` / `gpu.prepass` performance.

## Implementation

- **`packages/render/src/terrain/height-soften.ts` & `packages/render/src/terrain/cache.ts`:**
  - Exported `softenPointyRenderHeights(src, dst, stepM, waterLevelM)` called once at tile upload time inside `GpuTileCache.uploadLayer` (zero per-frame heap allocation via `#smoothHeightScratch`, keeping `cache.ts` under its `max-loc` cap and leaving caller `data.heights` and `bakeTerrainLayer` / WASM untouched).
  - Operates strictly inside the `67×67` 1-texel overlap apron (`[1..65]` reading immutable `[0..66]`), so adjacent tile border seams stay bit-exact (`0.000 m` crack/mismatch).
  - Leaves oceans, shorelines (`<= waterLevelM + 1.5 m`), flat planes, valleys (`excess <= 0`), and planar slopes completely unchanged (`returns src` directly when unaltered).
  - Above `waterLevelM + 1.5..7.5 m`, distinguishes 2D isolated spikes (`min(lapS, lapU)`), 1D V-cusps (`excess - cuspThresh`), and coarse sub-grid aliasing (`stepM > 4 m`), rounding sharp upward cusps smoothly toward the 4-neighbor mean and syncing `#layerHeights` so `GroundCoverPass` rests flush on the rendered surface.
- **`packages/render/src/terrain/terrain.wgsl`:** Added `farSpecCalm` distance calm-down (`1.0 -> 0.45` across `180..1200 m`) on `landSpec`.
- **`packages/render/src/terrain/surface-helpers.wgsl` & `terrain-material.wgsl`:** Calmed `cragSlope` normal gradients (`0.14/0.13/0.09 -> 0.10/0.09/0.06`) consistently across near and far surface shaders.
- **Tests:**
  - `packages/render/src/terrain/cache.test.ts`: verifies planar slope no-op, isolated 1-texel spike rounding, and bit-exact border seam preservation across adjacent tiles.
  - `packages/render/src/terrain/curvature-cdlod.test.ts`: verifies `farSpecCalm` across f32 and f16 terrain shaders.
  - `packages/render/src/terrain/pass.browser.test.ts`: WebGPU `DepthProbePass` regression test confirming isolated 1-texel spikes beyond `72 m` round cleanly while keeping golden frame (`23 / 9216` px diff) and CDLOD transitions intact.

## Live Apple Metal 3 Measurements (`pnpm bench -- --preset macbook --duration 4`, matched baseline `477d139d`)

- **`macbook-coastal-high`:** `gpu.terrain` `3.99 / 6.47 -> 2.68 / 4.75 ms`, `gpu.prepass` `1.03 / 1.50 -> 0.71 / 1.23 ms`, `gpu.frame` `8.61 / 13.00 -> 5.87 / 9.34 ms`, `render.interval p95` `33.32 -> 17.87 ms`
- **`macbook-coastal-low`:** `gpu.terrain` `3.57 / 3.81 -> 3.58 / 4.17 ms`, `gpu.prepass` `0.77 / 0.87 -> 0.77 / 0.81 ms`, `gpu.frame` `7.80 / 9.16 -> 7.69 / 8.24 ms`
- **`macbook-into-the-ground-high`:** `gpu.terrain` `3.48 / 4.40 -> 3.10 / 5.77 ms`, `gpu.prepass` `0.65 / 0.80 -> 0.62 / 0.86 ms`, `gpu.frame` `6.30 / 7.80 -> 5.81 / 9.19 ms`
- **`macbook-great-bare-low`:** `gpu.terrain` `2.45 / 2.58 -> 2.40 / 3.29 ms`, `gpu.prepass` `0.72 / 0.78 -> 0.66 / 0.74 ms`, `gpu.frame` `6.29 / 7.42 -> 4.11 / 6.95 ms`

## Verification

- Exact-head Stage 2 `CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` executed on final PR head.
