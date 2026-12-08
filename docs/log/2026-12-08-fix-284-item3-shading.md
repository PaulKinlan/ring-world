# 2026-12-08 fix-284-item3-shading (issue #284 item 3)

Tool: Antigravity (`[antigravity hydrogen-l-tf-xhigh]`). Branch `antigravity/fix-284-item3-shading` from `origin/main` (`8cfc3ed`).

## Goal

Address `#284` item 3 (`orbital-ground` / `great-ground` / `bishop-ground` flat washed-out sand with weak shading, hard-edged green horizon band, and unblended distant material transitions) cleanly within M1 (`packages/render/src/terrain/**`), while keeping `gpu.terrain` well under the `4.0 ms` budget, preserving `#284` item 2 flat ocean / coastal bleed fixes, keeping `atmos-seam-128x72.json` untouched (`0.00%`), and clearly separating M1 fixes from M1.5 work (`#161`, `#152`, `#155`, `docs/design/33`, `34`).

## Root Cause Diagnosis

1. **Flat washed-out sand & weak slope contrast (`terrain.wgsl`, `sand.json`, `tonemap.ts`):**
   - `sand.json` defines high linear reflectance (`[0.55, 0.45, 0.30]`, roughness `0.90`). With `terrain.wgsl`'s `albedo * sunCol * (ndotl * sunVis * 2.2) + albedo * hemi`, sunlit low-slope dunes saturated the shoulder of Narkowicz `aces` (`exposure = 1`), compressing gentle slope differences into uniform cream.
   - `terrain.wgsl` shaded fragments using vertex-interpolated `in.worldNormal` (only `vs` sampled `slopeTex`), smoothing away ridge crests and fine undulations, and uniform upward sky fill (`skyFill`) washed out shallow shadow slopes.
2. **Hard-edged green horizon band & lack of distant material blending (`cache.ts`, `terrain.wgsl`):**
   - `worldgen/src/terrain/layers.ts` emits discrete per-vertex material IDs (`sand` up to `18 m`, jumping straight to saturated `grass` `[0.10, 0.28, 0.06]` above `18 m`).
   - `cache.ts` baked each dry texel directly to its discrete palette RGB without transition feathering, and `terrain.wgsl` sampled a single `textureSampleLevel(materialTex, linearSampler, matUv, layer, 0.0)` with zero screen-space footprint filtering and without blending `material` or `slope` toward `parentLayer` across CDLOD morphs. On grazing horizon hills (`level 3..6`), a 1-texel boundary collapsed vertically to ~1–2 screen pixels.

## Changes (strictly inside `packages/render/src/terrain/**`)

1. **Edge-consistent dry-material transition feathering (`cache.ts`, `cache.test.ts`):**
   - Added fast allocation-free `blendMixedDryMaterials` (4 separable `[1, 2, 1]/4` horizontal + vertical passes) in `bakeTerrainLayer` when a tile contains `>= 2` distinct non-water materials (`sand <-> grass`, `grass <-> rock`, `rock <-> snow`), running strictly before Item 2's coastal dilation.
   - Uniform tiles (`hasMixedDry = false`) and Item 2's `water` / pure coastal `rock` fast paths stay untouched (`0 ns` extra work); shared border texels only average along shared edges (leaving corners invariant), guaranteeing bit-for-bit edge consistency across neighboring tiles.
2. **Per-pixel slopes, footprint filtering, parent-LOD blending & floating-origin micro-detail (`pass.ts`, `terrain.wgsl`):**
   - Exposed `slopeTex` (`binding 4`) to `FRAGMENT` in `pass.ts` and repurposed the unused `.w` slots of `atlasUvAndStep` and `morphParams` in `TileInstance` (`64` bytes unchanged) to pass `4096 m` periodic integer-wrapped `detailOriginS`/`detailOriginU` (`floorMod(ts * scale0, 64) * TILE_BASE_M`).
   - Moved `slopeTex` evaluation into `fs` (`sampleSlope` per pixel, morph-blended with `parentLayer` alongside `sampleMatFootprint` and flattened smoothly on `shoreWater` to preserve mirror-flat oceans).
   - Added `sampleMatFootprint` using uniform-control-flow `dpdx`/`dpdy` on `matUv` to filter anisotropically across foreshortened horizon texels (`footprint > 0.85`, capped at `±4` texels clamped to `[0.5/65, 64.5/65]`).
   - Added floating-origin-exact periodic `4096 m` value noise (`periodicNoiseGrad`, fading out completely by `240 m` so distant horizon & `atmos-seam` at `h = 320 m` stay untouched): asymmetric `2 m` sand wind ripples + `8 m` / `32 m` macro dune rolls + `1 m` grit on `sand`, and organic clump/facet detail on `grass`/`rock`.
   - Added high-luma highlight trim (`brightTrim`, keeping `grass`/`rock`/`water` at `1.0` and bringing bright `sand`/`snow` inside ACES contrast headroom), `distM > 500 m` horizon chroma calming (`<= 0.22`), and `ndotl`-modulated sky-fill occlusion (`skyOcc = 0.50 + 0.50 * ndotl`).
3. **Tests & golden (`cache.test.ts`, `pass.browser.test.ts`, `__golden__/terrain-128x72.json`):**
   - Added unit tests for monotonic dry boundary feathering and bit-exact shared edge matching across adjacent mixed-dry tiles in `cache.test.ts`.
   - Added WebGPU regression tests in `pass.browser.test.ts` verifying close-up flat sand micro-detail (`maxY < 245`, `maxY - minY >= 3`) without blowing out and smooth intermediate olive-scrub transition pixels across a `level 4` horizon ridge (`sand -> transition -> grass`).
   - Regenerated `packages/render/src/terrain/__golden__/terrain-128x72.json` (`0/9216` diff); kept `atmos-seam-128x72.json` unmodified at `0.00%` diff.

## Remaining M1.5 Scope (`docs/design/33`, `34`, `#161`, `#152`, `#155`)

- Scanned 1K/2K CC0 surface height/normal/roughness maps, triplanar cliffs, multi-layer height-based blending by slope/moisture/province palette, strata bands, and distance fade to layer average remain in `#161` (`render-surface-materials`, Wave 7).
- Marched terrain self-shadowing, GTAO (`order 160`), and histogram auto-exposure remain in M1.5 (`#152`, `render-shadows`, `render-ambient`, `render-post`).

## Measurements

### Headed Real-GPU (`1920x1080`, `apple · metal-3`, `high` quality)

Measured via `pnpm bench --gpu-check m1-integration` on final commit (`demos/m1-stand-on-the-ring/` restored uncommitted):

| Scene | Metric | Before (`8cfc3ed`) **p95** | After (`fix-284-item3`) p50 / **p95** / p99 / max | Budget |
| :--- | :--- | --- | --- | --- |
| `great-noon-walk` | `gpu.terrain` | `1.64 ms` | `1.76` / **`2.07`** / `2.19` / `2.29 ms` (`n=1887`) | `4.0 ms` (**PASS**) |
| `great-dusk-climb` | `gpu.terrain` | `1.89 ms` | `1.39` / **`2.75`** / `2.75` / `2.75 ms` (`n=987`) | `4.0 ms` (**PASS**) |
| `orbital-sunset-pan` | `gpu.terrain` | `1.99 ms` | `1.60` / **`2.72`** / `2.78` / `2.79 ms` (`n=658`) | `4.0 ms` (**PASS**) |
| `small-ring-arch` | `gpu.terrain` | `1.62 ms` | `0.24` / **`2.03`** / `2.05` / `3.52 ms` (`n=1014`) | `4.0 ms` (**PASS**) |
| All 4 scenes | `render.frame` (CPU) | — | p95 `0.98–2.85 ms` | `3.0 ms` (**PASS 4/4**) |

Visually inspected all 5 `1920x1080` ground screenshots (`great-ground.png`, `orbital-ground.png`, `bishop-ground.png`, `small-ground.png`, `tuned-ground.png`): golden sculpted dune ripples and warm/cool slope contrast in `bishop-ground` and `great-ground`, mirror-flat ocean water preserved, smooth sandy transitions around `small-ground` and `bishop-ground` distant shores, and organic meadow variation across `orbital-ground` and `tuned-ground`.

### Headless & Repo Checks

- `pnpm --filter @arcward/render test`: `27/27` files, `122/122` tests PASS (`terrain-128x72.json` `0/9216`, `atmos-seam-128x72.json` `0.00%`, `great-ring seam vs far` `23/9216` = `0.25%`, `terrain render CPU` software WebGPU `0.219 ms` total / `0.203 ms` pass).
- `pnpm check` (full workspace): verified below (`6/6` Turbo tasks PASS).
